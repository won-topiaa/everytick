/**
 * A wallet's recent trades and the profit it has taken, read from the chain.
 *
 * On a first look the wallet's latest transactions are listed (getSignaturesForAddress) and read one by one
 * (getTransaction), a few at a time; the wallet's own changes in each are turned into trades and profit by
 * features/wallet/model/pnl.ts. SOL paid or received is valued at SOL's price at that minute or hour (the series
 * the token tape uses).
 *
 * Where it is read from. Our own node keeps about three hours of transactions, the two other lanes about a day
 * (measured live on 2026-11-13); only the archive keeps everything, and it answers slowly. So the list is carried
 * on from lane to lane down to the archive, and each transaction is asked of our node first and then of the lanes
 * in turn (lib/rpclanes.ts). A deep first look therefore takes several looks; the block asks for them by itself.
 * A list the archive has not confirmed is not taken for the wallet's past: `listed` is false until it is.
 *
 * Our own record. What a look read is written down (features/wallet/server/store.ts) and never asked for again.
 * A later look, also after a restart, lists only what the wallet did since and adds it, so the record of a wallet
 * grows from its first look on, up to the store's limit.
 *
 * Bounds, so that one curious visitor cannot occupy the node or the provider: the latest WALLET_INDEX_TX
 * transactions on a first look (300 unless set), two wallets being read at once, each transaction given eight
 * seconds, a look given fourteen (the page asks again every twenty while a wallet is being read). What could not be read yet is counted and reported, and read on the next look.
 */
import { ANY_TX_VERSION, historyApart, rpc, rpcOwn, signaturesDeep, txDeep } from "@/lib/server/rpc";
import { priceAt } from "@/features/charts/model/priceat";
import { solHistory } from "@/features/spot/server/tokentape";
import { priced } from "@/features/spot/server/holdings";
import { deltasOf, fetchTx, realised, tradeOf, type Trade, type WalletPnl } from "@/features/wallet/model/pnl";
import { RECORD_MAX, keep, recordOf, type Row } from "@/features/wallet/server/store";

const LIMIT = Math.max(50, Math.min(1000, Number(process.env.WALLET_INDEX_TX) || 300));
const KEEP_MS = 5 * 60_000, RETRY_MS = 15_000, AT_ONCE = 4, WALLETS_AT_ONCE = 2, LOOK_MS = 14_000;

export interface WalletHistory {
  owner: string; updated: number;
  /** transactions read, and the span they cover (unix seconds) */
  read: number; from: number | null; to: number | null;
  /** the wallet has more history than was read */
  more: boolean;
  /** the list of its transactions is the wallet's own (it reached the limit, or the archive had no more); false while only the short-memory lanes have answered */
  listed: boolean;
  /** transactions listed but not read yet; while any are, the profit is not complete and the next look asks for them again */
  failed: number;
  /** listed transactions that neither our node nor a provider returns; not counted, and said so */
  beyond: number;
  /** the newest of those (unix seconds): what is counted begins after it */
  beyondTo: number | null;
  /** successful transactions that were not a trade (transfers, pools, token for token) */
  other: number;
  pnl: WalletPnl;
  /** the latest trades, newest first */
  trades: Trade[];
  names: Record<string, { symbol: string; icon: string | null }>;
}

/**
 * `owed`: transactions listed but not yet read (refused, timed out, or the look's time ran out); they are asked for
 * again on the next look. `settled`: the newest signature with nothing owed behind it — where a look after a
 * restart may start from, which `newest` is not while anything is owed.
 */
type Kept = { at: number; listed: boolean; newest: string | null; settled: string | null; wrote: string | null | undefined; wroteAt: number; txs: Map<string, { time: number; trade: Trade | null }>; owed: Map<string, number | null>; beyond: Map<string, number | null>; more: boolean; value: WalletHistory | null };
const kept = new Map<string, Kept>();
const running = new Map<string, Promise<WalletHistory>>();

export class Busy extends Error {}

export function walletHistory(owner: string): Promise<WalletHistory> {
  const k = kept.get(owner);
  // an answer with nothing owed is kept five minutes; one with transactions still unread, or a list not yet whole, is completed sooner
  if (k?.value && Date.now() - k.at < (k.owed.size || !k.listed ? RETRY_MS : KEEP_MS)) return Promise.resolve(k.value);
  const going = running.get(owner);
  if (going) return going;
  if (running.size >= WALLETS_AT_ONCE) return Promise.reject(new Busy("busy"));
  const job = read(owner).finally(() => running.delete(owner));
  running.set(owner, job);
  return job;
}

async function read(owner: string): Promise<WalletHistory> {
  let k = kept.get(owner);
  if (!k) {
    // a wallet that has been looked up before is carried on from our own record, not read from the start again
    const rec = recordOf(owner);
    k = { at: 0, listed: !!rec?.newest, newest: rec?.newest ?? null, settled: rec?.newest ?? null, wrote: rec ? rec.newest : undefined, wroteAt: 0, txs: new Map((rec?.rows || []).map((r) => [r.sig, { time: r.time, trade: r.trade }])), owed: new Map(), beyond: new Map(), more: rec?.more ?? false, value: null };
  }
  const started = Date.now();
  // Newest first; on a later look, only up to the newest one already read. Listed across the history lanes; where
  // the next look starts moves on only when the list is whole, so a stretch a short lane lost is asked for again.
  const { sigs, whole } = await signaturesDeep(owner, LIMIT, k.newest);
  if (!sigs.length && !whole) throw new Error("history lanes not answering");
  // a full list means there is more behind it: on a first look the wallet's older past, on a later one a stretch between the two looks
  if (whole) { if (!k.newest) k.more = sigs.length >= LIMIT; else if (sigs.length >= LIMIT) k.more = true; }
  k.listed = whole || (k.listed && !!k.newest);
  for (const s of sigs) if (!s.err && !k.txs.has(s.signature) && !k.beyond.has(s.signature)) k.owed.set(s.signature, s.blockTime);
  if (whole && sigs[0]) k.newest = sigs[0].signature;
  const todo = [...k.owed].map(([signature, blockTime]) => ({ signature, blockTime }));
  const oldest = Math.min(...todo.map((s) => s.blockTime || Infinity), Date.now() / 1000);
  const series = await solHistory(oldest * 1000).catch(() => [] as Awaited<ReturnType<typeof solHistory>>);
  const solUsd = (sec: number) => { for (const s of series) { const p = priceAt(s, sec); if (p != null) return p; } return null; };
  // every transaction version (ANY_TX_VERSION): asked for with 0, a version-1 transaction is an error, and a wallet
  // that sends only those was never read (seen on live, 2026-11-14: "Read 0 of 191")
  const ask = { encoding: "jsonParsed", maxSupportedTransactionVersion: ANY_TX_VERSION, commitment: "confirmed" };
  const apart = historyApart();
  // first our own node alone (free); where the history lanes are the same endpoints as everything else, the ordinary call
  const near = async (sig: string) => { const own = apart ? await rpcOwn<unknown>("getTransaction", [sig, ask]) : undefined; return own === undefined ? (apart ? null : rpc<unknown>("getTransaction", [sig, ask], 8000)) : own; };
  const fresh: Row[] = [];
  let next = 0, refused = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (;;) {
      const s = todo[next++]; if (!s) return;
      // a node that is refusing is not asked for the rest of the list now; what is owed is asked for on the next look
      if (refused >= 12) return;
      // a look has its time; the rest is read on the next one, which the block asks for by itself
      if (Date.now() - started > LOOK_MS) return;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const got = await fetchTx(s.signature, s.blockTime, Date.now(), near, apart ? (sig) => txDeep(sig, ask, s.blockTime) : null);
          if (got === "beyond") { k.beyond.set(s.signature, s.blockTime); k.owed.delete(s.signature); break; }
          if (got === "again") throw new Error("not there yet");
          const tx = got.tx as { blockTime?: number | null };
          const deltas = deltasOf(owner, tx), time = Number(tx.blockTime ?? s.blockTime) || 0;
          const row = { time, trade: deltas ? tradeOf({ sig: s.signature, time, deltas }, solUsd) : null };
          k.txs.set(s.signature, row); fresh.push({ sig: s.signature, ...row });
          k.owed.delete(s.signature); refused = 0;
          break;
        } catch { refused++; await new Promise((r) => setTimeout(r, 300 * (attempt + 1))); }
      }
    }
  }));
  const failed = k.owed.size;
  if (!failed && k.listed) k.settled = k.newest;
  // written down, so that none of it is asked for again; the next look after a restart starts where nothing was owed
  // (a wallet that did nothing new is still marked as looked at, once a day, so that it is not forgotten)
  if (fresh.length || k.wrote !== k.settled || started - k.wroteAt > 86_400_000) { if (keep(owner, k.settled, k.more, fresh, started)) { k.wrote = k.settled; k.wroteAt = started; } }
  // the record's length: a wallet's newest RECORD_MAX transactions
  if (k.txs.size > RECORD_MAX) for (const [sig] of [...k.txs].sort((a, b) => b[1].time - a[1].time).slice(RECORD_MAX)) k.txs.delete(sig);
  const all = [...k.txs.values()], trades = all.map((t) => t.trade).filter((t): t is Trade => !!t).sort((a, b) => b.time - a.time);
  const pnl = realised(trades);
  const names: WalletHistory["names"] = {};
  try { const got = await priced([...new Set([...pnl.tokens.slice(0, 40).map((t) => t.mint), ...trades.slice(0, 40).map((t) => t.mint)])]); for (const [mint, t] of got) names[mint] = { symbol: String(t.symbol || ""), icon: (t as { icon?: string | null }).icon ?? null }; } catch { /* names are a courtesy: the address is shown instead */ }
  const times = all.map((t) => t.time).filter((t) => t > 0);
  k.at = Date.now();
  k.value = { owner, updated: k.at, read: all.length, from: times.length ? Math.min(...times) : null, to: times.length ? Math.max(...times) : null, more: k.more, listed: k.listed, failed, beyond: k.beyond.size, beyondTo: k.beyond.size ? Math.max(0, ...[...k.beyond.values()].map((t) => t || 0)) || null : null, other: all.filter((t) => !t.trade).length, pnl, trades: trades.slice(0, 40), names };
  kept.set(owner, k);
  // a few hundred wallets at most are remembered
  if (kept.size > 300) for (const [key] of [...kept].sort((a, b) => a[1].at - b[1].at).slice(0, kept.size - 300)) kept.delete(key);
  return k.value;
}
