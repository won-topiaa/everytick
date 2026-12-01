/**
 * Tick tape for any Solana token, read off our own node.
 *
 * Every swap of a mint — pump.fun curve, PumpSwap, Raydium, Meteora, Orca, routed through Jupiter or not —
 * moves token balances. We read the transaction's pre/post balances and find the pool side of the trade:
 * the owner whose token balance and SOL/USDC balance moved in opposite directions (the curve PDA, the AMM
 * authority…). Price = quote moved / tokens moved, at the pool, so trader fees, tips and rent never leak in.
 * That reading is features/spot/model/tapeparse.ts, tested there against real transactions; this file is where they come from.
 *
 *   live      Yellowstone gRPC on the node, PROCESSED commitment: one stream, one filter per watched mint,
 *             rewritten in place as viewers come and go.
 *   history   getSignaturesForAddress + batched getTransaction against the node itself (2 ms away), so a
 *             token minted ten minutes ago has tick-level history; GeckoTerminal fills minute bars beyond.
 */
import { TapeGapRecovery } from "../model/tapeGapRecovery.ts";
import { isTapeFilter, planTapeShards } from "../model/tapeshard.ts";
import { catchUpWallets, onWatchChange, walletTx, watchedWallets } from "../../wallet/server/watch";
import { multAt, NO_SCALE, readUiScale, type UiScale } from "@/features/spot/model/uiscale";
import { ANY_TX_VERSION, fromGeyser, geyserIsV1, parsePrint, readRpc, WSOL, type Norm, type TapePrint } from "@/features/spot/model/tapeparse";
import { priceFrom, toCloses, type Closes } from "@/features/charts/model/priceat";
import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { shared } from "../../../lib/server/shared";
import { jupHeaders, jupTake, JUP_HOST } from "./jupbudget";
import { cgOnchainRequest, cgProEnabled } from "./coingecko";
import { rpc, rpcRaw } from "../../../lib/server/rpc";
import { live } from "../../perps/server/live";
import { ROLE, WEB_URL } from "../../../lib/server/role";
import { aggregate, foldTrimmed, type Bar } from "../../charts/server/bars";
import { cleanOutside } from "../../charts/model/spread";
import { jupBars, jupHasInterval } from "../../charts/server/jupcharts";
import { spotfeedCandles, spotfeedSolUsd } from "./spotfeed";
import { OutlierGuard, sane } from "@/features/spot/model/tapefilter";
import { joinBars } from "@/features/charts/model/joinbars";
import { busiestPools, MAX_TAPE_POOLS, wholeFrom } from "@/features/spot/model/tapepools";
import { tokenPools } from "@/features/asset/server/pools";

export type { TapePrint };

const MAX_PRINTS = 6000;
const MAX_TAPES = 300;

type Listener = (prints: TapePrint[]) => void;
class Tape {
  prints: TapePrint[] = [];
  seen = new Set<string>();
  listeners = new Set<Listener>();
  touched = Date.now();
  pools: string[] = [];
  /** the same addresses, for the reader: they settle which end of a trade is the pool (features/spot/model/tapeparse.ts) */
  poolSet: ReadonlySet<string> = new Set();
  ready: Promise<void>;
  /** ms: tick history is complete from here on (0 while `complete`) */
  coverFrom = 0;
  /** every swap since the token's first transaction is here: no other source is needed for any interval */
  complete = false;
  /** the history load has finished (whatever it found) */
  loaded = false;
  /** when this tape started listening (ms) */
  opened = Date.now();
  /** the mint's display multiplier settings; null until they have been read from the chain */
  scale: UiScale | null = null;
  /**
   * The multiplier every trade on this tape is priced with: the one in force now, for the whole history — the way
   * a split-adjusted chart works, and the way the outside history we join to is priced (Jupiter's daily series
   * for ANTHROPIC runs straight through its ×10 on 5 Nov). When a scheduled change takes effect while the tape is
   * open, the tape is emptied and loaded again with the new one.
   */
  mult = 1;
  /** live transactions that arrived before the multiplier was known: priced the moment it is */
  early: Norm[] = [];
  private guard = new OutlierGuard<TapePrint>();
  constructor(public mint: string) { this.ready = Promise.resolve(); }
  /** Live prints, newest last. */
  add(list: TapePrint[], notify = true) {
    const fresh: TapePrint[] = [];
    for (const p of list.slice().sort((a, b) => a.time - b.time)) {
      if (this.seen.has(p.id)) continue;
      this.seen.add(p.id);
      for (const ok of this.guard.push(p)) fresh.push(ok);
    }
    if (!fresh.length) return;
    const last = this.prints[this.prints.length - 1];
    this.prints.push(...fresh);
    if (last && fresh[0].time < last.time) this.prints.sort((a, b) => a.time - b.time);
    this.trim();
    if (notify) for (const fn of this.listeners) { try { fn(fresh); } catch { /* listener gone */ } }
  }
  /** History that arrives after live prints have started: cleaned on its own, then merged underneath them. */
  addHistory(list: TapePrint[]) {
    const old = sane(list.filter((p) => !this.seen.has(p.id)).sort((a, b) => a.time - b.time));
    if (!old.length) return;
    for (const p of old) this.seen.add(p.id);
    this.prints = [...old, ...this.prints].sort((a, b) => a.time - b.time);
    this.trim();
    this.guard.seed(this.prints);
  }
  /**
   * Forget everything held, for a reload in another unit. The outlier guard goes too: it remembers the old price
   * level and would throw the new one out as an error.
   */
  reset() {
    this.prints = []; this.seen = new Set(); this.guard = new OutlierGuard<TapePrint>();
    this.complete = false; this.coverFrom = Date.now(); this.loaded = false;
  }
  private trim() {
    if (this.prints.length <= MAX_PRINTS) return;
    const drop = this.prints.splice(0, this.prints.length - MAX_PRINTS);
    for (const p of drop) this.seen.delete(p.id);
    this.complete = false;
    this.coverFrom = Math.max(this.coverFrom, this.prints[0].time);
  }
}

const tapes = shared("tokenTapes", () => new Map<string, Tape>());

// ---------- the price of SOL ----------
// (reading a trade out of a transaction is features/spot/model/tapeparse.ts)

let solUsdCache = { v: 0, at: 0 };
let solUsdAsking = false;
/** The outside price, as a last resort. One request at a time: while no price is known every caller asks. */
async function refreshSolUsd() {
  if (solUsdAsking) return;
  solUsdAsking = true;
  try {
    if (!jupTake("bg")) return;
    const url = JUP_HOST + "/price/v3?ids=" + WSOL;
    const j = await fetch(url, { signal: AbortSignal.timeout(4000), headers: jupHeaders(url) }).then((r) => r.json());
    const v = Number(j?.[WSOL]?.usdPrice);
    if (v > 0) solUsdCache = { v, at: Date.now() };
  } catch { /* keep last */ } finally { solUsdAsking = false; }
}
let webSol = { v: 0, at: 0 };
if (ROLE === "worker") {
  // Fast local SOL/USD mark: prefer Rust et-spotfeed (:8925) sub-slot mark, fallback to web /api/ping every 500 ms.
  const poll = async () => {
    const sf = await spotfeedSolUsd();
    if (sf && sf > 0) { webSol = { v: sf, at: Date.now() }; return; }
    fetch(WEB_URL + "/api/ping", { signal: AbortSignal.timeout(1200) })
      .then((r) => r.json())
      .then((j) => { if (j?.sol > 0) webSol = { v: j.sol, at: Date.now() }; })
      .catch(() => undefined);
  };
  shared("tapeSolPoll", () => { void poll(); return setInterval(() => { void poll(); }, 500); });
}
export function solUsd(): number {
  if (ROLE === "worker") {
    if (webSol.v > 0 && Date.now() - webSol.at < 20_000) return webSol.v;
  } else {
    const m = live().list().find((r) => r.symbol === "SOL");
    const v = m?.mark ?? m?.mid ?? null;
    if (v && v > 0) return v;
  }
  if (Date.now() - solUsdCache.at > 30_000) void refreshSolUsd();
  return solUsdCache.v;
}

/**
 * The price of SOL, waited for. Right after a start no source has answered yet (the worker hears from the web
 * process every 2 s, the outside price takes a request), and a history load that began in that moment used to
 * give up at once: the first charts opened after every restart had no ticks for as long as someone kept
 * watching them. Each call to solUsd() also nudges the outside source, so a few seconds is enough.
 */
async function solKnown(): Promise<number> {
  for (let i = 0; i < 24; i++) {
    const v = solUsd();
    if (v > 0) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  return 0;
}

/**
 * SOL in dollars over time, for valuing history (features/charts/model/priceat.ts says why the current price will not do):
 * one-minute candles, about two days of them, and hourly ones for months — from the market hub, directly in the
 * web process and over HTTP from the worker. The minutes are kept for a minute, the hours for ten. A series that
 * cannot be had is simply absent: the trades it would have covered fall to the next one, and at last to the
 * current price, which is what all of history used to get.
 */
const solPast = shared("tapeSolPast", () => ({ fine: null as Closes | null, fineAt: 0, coarse: null as Closes | null, coarseAt: 0 }));
async function solSeries(step: number): Promise<Closes | null> {
  try {
    if (ROLE !== "worker") {
      const r = await wait(live().candles("SOL", step, false), 2500);
      return r.done ? toCloses(step, r.value) : null;
    }
    const j = await fetch(WEB_URL + "/api/live/candles?symbol=SOL&interval=" + step, { signal: AbortSignal.timeout(2500) }).then((r) => r.json());
    const c = j?.cols;
    if (!Array.isArray(c?.t) || !Array.isArray(c.o) || !Array.isArray(c.c)) return null;
    return toCloses(step, (c.t as number[]).map((time, i) => ({ time: Number(time), open: Number(c.o[i]), close: Number(c.c[i]) })));
  } catch { return null; }
}
/** The series to value trades back to `oldestMs` with, finest first. */
export async function solHistory(oldestMs: number): Promise<(Closes | null)[]> {
  const now = Date.now();
  if (now - solPast.fineAt > 60_000) {
    const got = await solSeries(60);
    if (got?.t.length) { solPast.fine = got; solPast.fineAt = now; }
  }
  // the hours are only needed for trades older than the minutes reach
  if ((!solPast.fine || oldestMs / 1000 < solPast.fine.t[0]) && now - solPast.coarseAt > 600_000) {
    const got = await solSeries(3600);
    if (got?.t.length) { solPast.coarse = got; solPast.coarseAt = now; }
  }
  return [solPast.fine, solPast.coarse];
}

// ---------- the mint's display multiplier ----------

/**
 * Reads the mint's scaled-UI-amount multiplier before anything is priced. Three tries; if the node cannot answer,
 * the tape goes on unscaled (right for every ordinary token) and asks again each minute — and when a multiplier
 * does turn up later, the tape is emptied and loaded again rather than left with prices in two units.
 */
async function learnScale(t: Tape) {
  const read = async () => readUiScale((await rpc<{ value: unknown }>("getAccountInfo", [t.mint, { encoding: "jsonParsed", commitment: "confirmed" }], 4000)).value);
  let got: UiScale | null = null;
  for (const wait of [0, 250, 1000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try { got = await read(); break; } catch { /* next try */ }
  }
  if (!got) {
    console.error("[tape] multiplier of " + t.mint + " unread: pricing unscaled for now");
    const again = setInterval(async () => {
      if (tapes.get(t.mint) !== t) { clearInterval(again); return; }
      try {
        const late = await read();
        clearInterval(again);
        t.scale = late;
        if (multAt(late, Date.now()) !== t.mult) reprice(t, multAt(late, Date.now()));
      } catch { /* next minute */ }
    }, 60_000);
  }
  // A mint that carries the multiplier setting can be given a new one at any time (a split announced tomorrow,
  // a share token's accrual): it is read again every ten minutes for as long as the tape lives. A mint without
  // the setting can never gain it — extensions are fixed when a mint is created — so those are not asked again.
  if (got && got !== NO_SCALE) {
    const watch = setInterval(async () => {
      if (tapes.get(t.mint) !== t) { clearInterval(watch); return; }
      try {
        const now = await read();
        t.scale = now;
        if (multAt(now, Date.now()) !== t.mult) reprice(t, multAt(now, Date.now()));
      } catch { /* next time */ }
    }, 10 * 60_000);
  }
  t.scale = got || NO_SCALE;
  t.mult = multAt(t.scale, Date.now());
  const sol = solUsd();
  const held = t.early; t.early = [];
  if (!sol) return;
  const prints: TapePrint[] = [];
  for (const n of held) { const p = parsePrint(n, t.mint, sol, t.mult, t.poolSet); if (p) prints.push(p); }
  if (prints.length) { geo.ticks += prints.length; t.add(prints); }
}

/** The multiplier changed under an open tape: what it holds is in the old unit, so it starts over in the new one. */
function reprice(t: Tape, mult: number) {
  console.error("[tape] " + t.mint + " multiplier " + t.mult + " -> " + mult + ": reloading");
  t.mult = mult;
  t.reset();
  void backfill(t).catch((e) => console.error("[tape] backfill " + String((e as Error).message)));
}

// ---------- history from the node ----------

const SIG_PAGE = 1000, SIG_USE = 900, TX_BATCH = 75, RETRY_MAX = 300;
/**
 * What the history has read since the process started, shown on /api/health. `v1`: version 1 transactions read
 * (zero for long means they are being lost again). `newer`: a format this code does not know. `odd`: answers
 * without the parts pricing needs. `missed`: transactions the node would not give, after a second try.
 */
const hist = shared("tapeHistory", () => ({ read: 0, v1: 0, newer: 0, odd: 0, missed: 0 }));

/**
 * Reads transactions by signature, four batches at a time, and hands each readable one to `each`. Returns the
 * signatures the node gave no answer for — busy, limited, a whole batch lost — so the caller can ask again
 * instead of quietly drawing a chart with holes.
 */
async function readTxs(sigs: string[], each: (n: Norm) => void): Promise<string[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < sigs.length; i += TX_BATCH) chunks.push(sigs.slice(i, i + TX_BATCH));
  const missed: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      const body = JSON.stringify(chunk.map((sig, i) => ({ jsonrpc: "2.0", id: i, method: "getTransaction", params: [sig, { encoding: "json", maxSupportedTransactionVersion: ANY_TX_VERSION, commitment: "confirmed" }] })));
      let arr: unknown = null;
      try { arr = JSON.parse((await rpcRaw(body)).text); } catch { /* node busy: live ticks still flow */ }
      if (!Array.isArray(arr)) { missed.push(...chunk); continue; }
      // answers of a batch may come back in any order: matched to their signature by id
      const byId = new Map<unknown, unknown>();
      for (const a of arr) byId.set((a as { id?: unknown } | null)?.id, a);
      for (let i = 0; i < chunk.length; i++) {
        const got = readRpc(byId.get(i));
        if (got.ok) { hist.read += 1; if (got.version === 1) hist.v1 += 1; each(got.n); }
        else if (got.why === "refused" || got.why === "absent") missed.push(chunk[i]);
        else if (got.why === "version") hist.newer += 1;
        else if (got.why === "shape") hist.odd += 1;
        // "failed": the transaction failed on chain, nothing was traded
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return missed;
}

/**
 * A load that could not even begin — no SOL price yet, or the node not listing the token's transactions — is
 * tried again after these waits. It used to be marked loaded on the spot, and a tape someone kept watching then
 * stayed without history for good: the page stopped asking, and "no trades on record" was shown for a busy token.
 */
const BEGIN_AGAIN_MS = [5_000, 15_000, 45_000];

async function backfill(t: Tape, attempt = 0) {
  let began = false;
  try {
    const sol = await solKnown();
    if (!sol) { console.error("[tape] " + t.mint + " history not loaded: no SOL price"); return; }
    const addrs = [t.mint, ...t.pools];
    let listed = true;
    const lists = await Promise.all(addrs.map((a) => rpc<{ signature: string; slot: number; err: unknown; blockTime: number | null }[]>("getSignaturesForAddress", [a, { limit: SIG_PAGE, commitment: "confirmed" }], 8000).catch(() => { listed = false; return []; })));
    const bySig = new Map<string, { signature: string; slot: number; blockTime: number | null }>();
    for (const l of lists) for (const s of l) if (!s.err) bySig.set(s.signature, s);
    // "everything": no list hit its page limit and nothing had to be left out
    const everything = listed && lists.every((l) => l.length < SIG_PAGE) && bySig.size <= SIG_USE;
    const picked = [...bySig.values()].sort((a, b) => b.slot - a.slot).slice(0, SIG_USE);
    const sigs = picked.map((s) => s.signature);
    if (!sigs.length) {
      // nothing listed because the node did not answer is not "this token has no transactions"
      if (!listed) return;
      began = true;
      if (everything) t.complete = true; else t.coverFrom = Date.now();
      return;
    }
    began = true;
    // a SOL-paid trade is worth what SOL was worth when it happened, not what it is worth now
    const past = await solHistory((picked[picked.length - 1].blockTime || 0) * 1000);
    const out: TapePrint[] = [];
    let oldest = Infinity;
    const each = (n: Norm) => {
      oldest = Math.min(oldest, n.time);
      const p = parsePrint(n, t.mint, priceFrom(past, n.time / 1000, sol), t.mult, t.poolSet);
      if (p) out.push(p);
    };
    let missed = await readTxs(sigs, each);
    // One more try for what the node did not answer. Not when it answered (almost) nothing: then the node is
    // down or refusing batches, and asking for everything again only doubles the wait.
    if (missed.length && missed.length <= RETRY_MAX) {
      await new Promise((r) => setTimeout(r, 400));
      missed = await readTxs(missed, each);
    }
    // Ticks are complete from the oldest transaction read — unless some in between stayed unread: then only from
    // just after the newest of those. Claiming more would drop the outside candles that cover the hole.
    let from = Number.isFinite(oldest) ? oldest : Date.now();
    // with several pools, a busy one's list can end (its page limit) long after a quiet one's begins: before that
    // cut-off the busy pool's trades are missing, so the ticks are whole only from there (tapepools.ts, wholeFrom)
    const cut = wholeFrom(lists.map((l) => ({ full: l.length >= SIG_PAGE, oldestMs: l.length && l[l.length - 1].blockTime ? l[l.length - 1].blockTime! * 1000 : null })), picked.length && picked[picked.length - 1].blockTime ? picked[picked.length - 1].blockTime! * 1000 : null, bySig.size > SIG_USE);
    if (cut != null) from = Math.max(from, cut);
    if (missed.length) {
      hist.missed += missed.length;
      console.error("[tape] " + t.mint + " history: " + missed.length + " of " + sigs.length + " transactions unread");
      const lost = new Set(missed);
      let hole = 0, undated = false;
      for (const s of picked) if (lost.has(s.signature)) { if (s.blockTime) hole = Math.max(hole, s.blockTime * 1000); else undated = true; }
      from = undated ? Date.now() : Math.max(from, hole + 1000);
    }
    t.complete = everything && missed.length === 0;
    t.coverFrom = t.complete ? 0 : from;
    t.addHistory(out);
  } finally {
    if (began || attempt >= BEGIN_AGAIN_MS.length || tapes.get(t.mint) !== t) t.loaded = true;
    else setTimeout(() => { if (tapes.get(t.mint) === t) void backfill(t, attempt + 1).catch((e) => console.error("[tape] backfill " + String((e as Error).message))); }, BEGIN_AGAIN_MS[attempt]);
  }
}

// ---------- live from Geyser ----------

// followed wallets ride the same stream: when the set changes, the filters are written again
onWatchChange(() => rewrite());

interface TapeStream { write: (req: unknown) => void }
const geo = shared("tapeGeyser", () => ({
  stream: null as TapeStream | null, starting: false, timer: null as NodeJS.Timeout | null,
  connected: false, lastRx: 0, ticks: 0, v1: 0, mod: null as unknown,
  shards: 0, watchedKeys: 0, capacityKeys: 7000, overflowMints: [] as string[],
}));

/**
 * Shard watched mints and pools across up to 7 Yellowstone gRPC transaction filters (1,000 accounts each;
 * 1 of the node's 8 filters is reserved for followed wallets). Mints with live viewers come first, then
 * most recently touched. Any mints beyond the 7,000-key cap are tracked in `geo.overflowMints` so the
 * gap/poll loop keeps them alive instead of silently dropping ticks.
 */
function request() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod = geo.mod as any;
  const plan = planTapeShards(
    [...tapes.values()].map((t) => ({ mint: t.mint, pools: t.pools, listeners: t.listeners.size, touched: t.touched })),
  );
  geo.shards = plan.shards.length;
  geo.watchedKeys = plan.watchedKeys;
  geo.capacityKeys = plan.capacityKeys;
  geo.overflowMints = plan.overflowMints;
  const transactions: Record<string, unknown> = {};
  for (const shard of plan.shards) {
    transactions[shard.name] = { vote: false, failed: false, accountInclude: shard.keys, accountExclude: [], accountRequired: [] };
  }
  // the wallets pages follow live (features/wallet/server/watch.ts), as a filter of their own
  const wallets = watchedWallets();
  if (wallets.length) transactions.wallets = { vote: false, failed: false, accountInclude: wallets, accountExclude: [], accountRequired: [] };
  return { slots: { beat: { filterByCommitment: true } }, accounts: {}, transactionsStatus: {}, blocks: {}, blocksMeta: {}, entry: {}, accountsDataSlice: [], transactions, commitment: mod?.CommitmentLevel?.PROCESSED ?? 0 };
}

function rewrite() {
  if (geo.timer) return;
  geo.timer = setTimeout(() => {
    geo.timer = null;
    if (geo.stream) { try { geo.stream.write(request()); } catch (e) { console.error("[tape] rewrite " + String((e as Error).message)); } }
    else void startStream();
  }, 120);
}

async function startStream() {
  if (geo.stream || geo.starting || !process.env.GEYSER_URL) return;
  geo.starting = true;
  try {
    const mod = await import("@triton-one/yellowstone-grpc");
    geo.mod = mod;
    const Client = mod.default;
    const client = new Client(process.env.GEYSER_URL, process.env.GEYSER_TOKEN || undefined, { grpcMaxDecodingMessageSize: 64 * 1024 * 1024, grpcHttp2KeepAliveInterval: 10_000 }, { backoff: { initialIntervalMs: 300, multiplier: 2, maxRetries: 1_000_000 }, policy: "NoReplay" });
    await client.connect();
    const stream = await client.subscribeWithReconnect(request() as never);
    geo.stream = stream as unknown as TapeStream;
    geo.connected = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stream.on("data", (ev: any) => {
      if (ev.type !== "Update") return;
      const up = ev.update;
      beat();
      if (!up?.transaction || !Array.isArray(up.filters)) return;
      const rx = Date.now();
      geo.lastRx = rx;
      const n = fromGeyser(up.transaction, rx);
      if (!n) return;
      if ((up.filters as string[]).includes("wallets")) walletTx(n);
      const sol = solUsd();
      if (!sol) return;
      if (!(up.filters as string[]).some(isTapeFilter)) return;
      // counted so /api/health can show that version 1 transactions do arrive on the stream
      if (geyserIsV1(up.transaction)) geo.v1 = (geo.v1 || 0) + 1;
      const mints = new Set<string>();
      for (const tb of n.preTok) mints.add(tb.mint);
      for (const tb of n.postTok) mints.add(tb.mint);
      for (const m of mints) {
        const t = tapes.get(m);
        if (!t) continue;
        // a trade priced before the multiplier is known would be off by that multiplier: it waits (briefly)
        if (!t.scale) { if (t.early.length < 400) t.early.push(n); continue; }
        // a scheduled multiplier has just taken effect: everything held is in the old unit
        if (multAt(t.scale, rx) !== t.mult) { reprice(t, multAt(t.scale, rx)); }
        const p = parsePrint(n, t.mint, sol, t.mult, t.poolSet);
        if (p) {
          geo.ticks++;
          t.add([p]);
          // Keep worker/web SOL/USD mark slot-fresh whenever a SOL-USD swap prints directly on Yellowstone.
          if (t.mint === WSOL && p.price > 1 && p.quote >= 50) {
            solUsdCache = { v: p.price, at: rx };
            if (ROLE === "worker") webSol = { v: p.price, at: rx };
          }
        }
      }
    });
    const reset = (why: string) => { console.error("[tape] stream " + why); geo.stream = null; geo.connected = false; setTimeout(() => { if (tapes.size || watchedWallets().length) void startStream(); }, 2000); };
    stream.on("error", (e: Error) => reset("error " + String(e.message || e)));
    stream.on("end", () => reset("end"));
  } catch (e) {
    console.error("[tape] " + String((e as Error).message || e));
    setTimeout(() => { if (tapes.size || watchedWallets().length) void startStream(); }, 3000);
  } finally { geo.starting = false; }
}

export function tapeStatus() {
  return {
    gaps: { lastBeat: gap.lastBeat, downSince: gap.downSince, gaps: gap.gaps, filled: gap.filled, polls: gap.polls, pendingSince: recovery.pendingSince, retryAt: recovery.nextAttempt, failedReads: recovery.failures, down: gap.downSince ? Date.now() - gap.downSince : 0 },
    connected: geo.connected, watched: tapes.size, shards: geo.shards, watchedKeys: geo.watchedKeys, capacityKeys: geo.capacityKeys, overflow: geo.overflowMints.length, ticks: geo.ticks, lastRx: geo.lastRx, v1: geo.v1 || 0, history: { ...hist },
    // candles of SOL's own price held for valuing history: zero means history is valued at the current price
    solPast: { minutes: solPast.fine?.t.length || 0, hours: solPast.coarse?.t.length || 0 },
  };
}

// ---------- gaps: while the node's stream is away, and after it comes back ----------
//
// The stream is alive when something arrives: every slot sends a beat (about 2.5 a second). Silence for BEAT_LOST_MS
// is a gap — the node restarting, catching up, the connection dropped. While it lasts, the tapes someone is watching
// and the wallets someone follows are read from the transaction history every POLL_MS (through whichever RPC is
// healthy: the public ones while our node is down). When the beat comes back, everything touched since the gap began
// is read once more from history, so the charts, trade lists and wallet alerts have no hole. Prints are kept by
// signature, so what the stream and the history both deliver counts once.
const BEAT_LOST_MS = 4000, POLL_MS = 4000, POLL_TAPES = 5, AFTER_TAPES = 40, GAP_SIGS = 300;
const gap = shared("tapeGap", () => ({ lastBeat: 0, downSince: 0, gaps: 0, filled: 0, polls: 0, timer: null as NodeJS.Timeout | null }));
const recovery = shared("tapeGapRecovery", () => new TapeGapRecovery());
type TapeResume = { since: number; address: Map<string,string | null> };
const progress = shared("tapeReconnectCursors", () => ({ tapes: new WeakMap<Tape,TapeResume>() }));

function beat() {
  gap.lastBeat = Date.now();
  if (gap.downSince) {
    const since = gap.downSince;
    gap.downSince = 0;
    console.error("[tape] stream back after " + Math.round((Date.now() - since) / 1000) + "s: reading the gap from history");
    progress.tapes = new WeakMap();
    recovery.request(since-5000);
    void recovery.run(Date.now(),null,fillGap).catch((e) => console.error("[tape] gap " + String((e as Error).message)));
  }
}

/** Merge available prints immediately. Failed RPC reads keep the reconnect window eligible for another pass. */
async function catchUp(t: Tape, since: number, full: boolean): Promise<boolean> {
  const sol = solUsd() || (await solKnown());
  if (!sol) return false;
  let resume = full ? progress.tapes.get(t) : undefined;
  if (full && resume?.since !== since) {
    resume = { since, address: new Map() };
    progress.tapes.set(t,resume);
  }
  const seenPages = resume?.address;
  const addresses = [...new Set([t.mint,...t.pools])];
  const active = addresses.filter(a => seenPages?.get(a)!==null);
  let listed = true;
  const next = new Map<string,string | null>();
  const sigs = new Set<string>();
  await Promise.all(active.map(async a => {
    const before = seenPages?.get(a);
    try {
      const list = await rpc<{signature:string; err:unknown; blockTime:number | null}[]>("getSignaturesForAddress",
        [a,{limit:GAP_SIGS,commitment:"confirmed",...(before ? {before} : {})}],6000);
      for (const x of list) if (!x.err && !t.seen.has(x.signature) && (x.blockTime==null || x.blockTime*1000>=since)) sigs.add(x.signature);
      const oldest = list.at(-1);
      next.set(a,list.length===GAP_SIGS && oldest && (oldest.blockTime==null || oldest.blockTime*1000>=since) ? oldest.signature : null);
    } catch { listed = false; }
  }));
  if (sigs.size) {
    const past = since<Date.now()-10*60_000 ? await solHistory(since) : null;
    const out: TapePrint[] = [];
    const missed = await readTxs([...sigs],n => {
      const p = parsePrint(n,t.mint,past ? priceFrom(past,n.time/1000,sol) : sol,t.mult,t.poolSet);
      if (p) out.push(p);
    });
    if (out.length) { t.add(out.sort((a,b) => a.time-b.time)); gap.filled += out.length; }
    if (missed.length) return false;
  }
  for (const [address,cursor] of next) seenPages?.set(address,cursor);
  return listed && (!seenPages || addresses.every(a => seenPages.get(a)===null));
}

async function fillGap(since: number, full: boolean) {
  const ranked = [...tapes.values()].filter(t => t.listeners.size || t.touched>=since)
    .sort((a,b) => b.listeners.size-a.listeners.size || b.touched-a.touched).slice(0,full ? AFTER_TAPES : POLL_TAPES);
  let complete = true;
  for (const t of ranked) {
    if (!t.scale || !await catchUp(t,since,full).catch(() => false)) complete = false;
  }
  await catchUpWallets(since, (a) => rpc<{ signature: string; err: unknown; blockTime: number | null }[]>("getSignaturesForAddress", [a, { limit: 50, commitment: "confirmed" }], 6000), readTxs);
  return complete;
}

// the watch: a gap starts when the beat stops; while it lasts, the watched tapes and wallets are polled.
// Active tapes that exceeded the 7,000-key Yellowstone filter capacity are also polled so no viewer goes dark.
if (!gap.timer) gap.timer = setInterval(() => {
  if (recovery.pendingSince !== null) void recovery.run(Date.now(),null,fillGap).catch(() => undefined);
  const now = Date.now();
  if (geo.overflowMints.length) {
    const activeOverflow = geo.overflowMints
      .map((m) => tapes.get(m))
      .filter((t): t is Tape => !!t && t.listeners.size > 0 && !!t.scale)
      .slice(0, POLL_TAPES);
    for (const t of activeOverflow) void catchUp(t, now - 15_000, false).catch(() => undefined);
  }
  if (!geo.stream && !tapes.size && !watchedWallets().length) return;
  if (!gap.lastBeat || now - gap.lastBeat < BEAT_LOST_MS) return;
  if (!gap.downSince) { gap.downSince = gap.lastBeat; gap.gaps++; console.error("[tape] stream silent: polling history until it is back"); }
  gap.polls++;
  void recovery.run(now, Math.max(gap.downSince, now - 120_000) - 5000, fillGap).catch(() => undefined);
}, POLL_MS);

// ---------- public ----------

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function validMint(m: string) { return MINT_RE.test(m); }

/** Open (or reuse) a mint's tape: history loads once, the live filter is added to the shared stream. */
export function openTape(mint: string, pools: string[] = []): Tape {
  let t = tapes.get(mint);
  const asked = [...new Set(pools.filter((p) => p && p !== mint && MINT_RE.test(p)))];
  if (t) {
    t.touched = Date.now();
    // A tape first opened by someone who did not know the pools (the slippage reader, or a request that came
    // before the pool list) used to stay without them for as long as it lived. It takes them on when they come:
    // from then the live filter listens on them and they settle which side a relayed trade was on. History already
    // read is not read again.
    const more = asked.filter((p) => !t!.poolSet.has(p)).slice(0, Math.max(0, MAX_TAPE_POOLS - t.pools.length));
    if (more.length) { t.pools = [...t.pools, ...more]; t.poolSet = new Set(t.pools); rewrite(); }
    return t;
  }
  if (tapes.size >= MAX_TAPES) evict(true);
  t = new Tape(mint);
  t.pools = asked.slice(0, MAX_TAPE_POOLS);
  t.poolSet = new Set(t.pools);
  tapes.set(mint, t);
  const tape = t;
  // the pools that carry the trading are found before history is read, so history covers them too
  t.ready = learnScale(tape).then(() => findPools(tape)).then(() => backfill(tape)).catch((e) => console.error("[tape] backfill " + String((e as Error).message)));
  rewrite();
  return t;
}

/**
 * The token's busiest pools (DEX Screener's list, kept a minute), added to the tape before its history is read:
 * a swap does not always name the mint, so without its pools a tape misses most trades of a token that trades
 * outside its first pool (features/spot/model/tapepools.ts). Waited for at most 2.5 s; a tape opens without them
 * rather than late, and they join the live filter whenever they come.
 */
async function findPools(t: Tape) {
  const book = await Promise.race([tokenPools(t.mint).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 2500))]);
  if (!book) return;
  const more = busiestPools(t.pools, book.pools, t.mint);
  if (more.length) { t.pools = [...t.pools, ...more]; t.poolSet = new Set(t.pools); rewrite(); }
}

function evict(force = false) {
  const now = Date.now();
  const idle = [...tapes.values()].filter((t) => !t.listeners.size && now - t.touched > (force ? 0 : 10 * 60_000)).sort((a, b) => a.touched - b.touched);
  for (const t of idle.slice(0, force ? Math.max(1, idle.length >> 2) : idle.length)) tapes.delete(t.mint);
  if (idle.length) rewrite();
}
shared("tapeEvict", () => setInterval(() => evict(false), 60_000));

export function subscribeTape(t: Tape, fn: Listener) { const first = !t.listeners.size; t.listeners.add(fn); t.touched = Date.now(); if (first) rewrite(); return () => { t.listeners.delete(fn); t.touched = Date.now(); }; }

/** Latest live on-chain swap print price for a watched mint (no network). */
export function tapeLastPrice(mint: string): { price: number; slot: number; time: number } | null {
  const t = tapes.get(mint);
  const last = t?.prints[t.prints.length - 1];
  return last && last.price > 0 ? { price: last.price, slot: last.slot, time: last.time } : null;
}

/**
 * Fold tick prints into OHLCV bars. Regular SPL spot/meme/DEX tokens use raw exact `aggregate()`
 * (100% authentic on-chain wicks matching Pump.fun/Axiom); only Token-2022 scaled-UI stocks use `foldTrimmed()`.
 */
export function foldPrints(prints: TapePrint[], interval: number, from = 0, trim = false): Bar[] {
  const mapped = prints.filter((p) => p.time >= from).map((p) => ({ id: p.id, time: Math.floor(p.time / 1000), price: p.price, base: p.base, quote: p.quote, side: p.side }));
  return trim ? foldTrimmed(mapped, interval) : aggregate(mapped, interval);
}

// ---------- minute history beyond our ticks (GeckoTerminal) ----------
// The public API is free, has no key, and is quick to answer 429: a handful of calls in a row is enough. So it is
// asked slowly and as rarely as possible:
//  - one call at a time, at least GT_GAP apart; a 429 stops all calls for a while;
//  - a pool address is remembered for a day, a series for six hours, both on disk so a restart costs nothing;
//  - a series is fetched once per tape (our own ticks continue from where it ends);
//  - a token whose whole history we hold is never asked about.
// A caller that cannot be served now is told `later`: the page keeps what it has and asks again.

const GT_DIR = path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "gt");
// CoinGecko Pro Analyst plan provides 500 req/min on `/onchain/...` (~8 req/s) vs ~30 req/min on public GeckoTerminal.
const GT_PRO = cgProEnabled();
const GT_GAP_MIN = GT_PRO ? 150 : 3000;
const GT_GAP_START = GT_PRO ? 180 : 4000;
const GT_GAP_MAX = GT_PRO ? 4000 : 15_000;
const GT_QUEUE = GT_PRO ? 40 : 10;
const GT_BACKOFF = GT_PRO ? 8_000 : 45_000;
const SERIES_MS = 6 * 3600_000;
interface Series { bars: Bar[]; at: number }
const gt = shared("gtCache4", () => ({
  gap: GT_GAP_START, streak: 0, badHint: new Set<string>(),
  pools: new Map<string, { pool: string | null; at: number }>(), poolsLoaded: false, poolsDirty: false,
  bars: new Map<string, Series>(), busy: new Map<string, Promise<{ bars: Bar[]; later: boolean }>>(),
  chain: Promise.resolve() as Promise<unknown>, queued: 0, last: 0, backoffUntil: 0,
  stats: { ok: 0, limited: 0, failed: 0, shed: 0, lastStatus: 0, lastAt: 0 },
}));
export function historyStatus() { return { ...gt.stats, pro: cgProEnabled(), gapMs: Math.round(gt.gap), queued: gt.queued, paused: Date.now() < gt.backoffUntil, series: gt.bars.size, pools: gt.pools.size }; }

/** One paced call. "later": not now (queue full, or the API asked us to slow down). null: asked and failed. */
function gtGet(path: string): Promise<unknown | "later" | null> {
  if (Date.now() < gt.backoffUntil || gt.queued >= GT_QUEUE) { gt.stats.shed += 1; return Promise.resolve("later"); }
  gt.queued += 1;
  const run = async (): Promise<unknown | "later" | null> => {
    try {
      const gap = gt.last + gt.gap - Date.now();
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      if (Date.now() < gt.backoffUntil) { gt.stats.shed += 1; return "later"; }
      gt.last = Date.now();
      const req = cgOnchainRequest(path);
      const r = await fetch(req.url, { headers: req.headers, signal: AbortSignal.timeout(6000) });
      gt.stats.lastStatus = r.status; gt.stats.lastAt = Date.now();
      if (r.status === 429) { gt.stats.limited += 1; gt.streak = 0; gt.gap = Math.min(GT_GAP_MAX, gt.gap * 1.5); gt.backoffUntil = Date.now() + GT_BACKOFF; return "later"; }
      if (!r.ok) { gt.stats.failed += 1; return null; }
      gt.stats.ok += 1;
      if (++gt.streak % 8 === 0) gt.gap = Math.max(GT_GAP_MIN, gt.gap * 0.9);
      return await r.json();
    } catch { gt.stats.failed += 1; return null; } finally { gt.queued -= 1; }
  };
  const p = gt.chain.then(run, run);
  gt.chain = p.catch(() => undefined);
  return p;
}

async function loadPools() {
  if (gt.poolsLoaded) return;
  gt.poolsLoaded = true;
  try { for (const [k, v] of JSON.parse(await readFile(path.join(GT_DIR, "pools.json"), "utf8")) as [string, { pool: string | null; at: number }][]) if (!gt.pools.has(k)) gt.pools.set(k, v); } catch { /* first run */ }
  shared("gtPoolSave", () => setInterval(() => {
    if (!gt.poolsDirty) return;
    gt.poolsDirty = false;
    const rows = [...gt.pools.entries()].filter(([, v]) => v.pool).slice(-8000);
    void mkdir(GT_DIR, { recursive: true }).then(() => writeFile(path.join(GT_DIR, "pools.json.tmp"), JSON.stringify(rows))).then(() => rename(path.join(GT_DIR, "pools.json.tmp"), path.join(GT_DIR, "pools.json"))).catch(() => undefined);
  }, 60_000));
}
/** The pool with the most trades in the last day: that is the one whose minute candles have the fewest holes. */
async function gtPool(mint: string): Promise<{ pool: string | null; later: boolean }> {
  await loadPools();
  const c = gt.pools.get(mint);
  if (c && Date.now() - c.at < (c.pool ? 24 * 3600_000 : 5 * 60_000)) return { pool: c.pool, later: false };
  const j = await gtGet(`/networks/solana/tokens/${mint}/pools?page=1&sort=h24_tx_count_desc`) as { data?: { attributes?: { address?: string } }[] } | "later" | null;
  if (j === "later") return { pool: c?.pool ?? null, later: true };
  if (!j) return { pool: c?.pool ?? null, later: false };
  const pool = j.data?.[0]?.attributes?.address ?? null;
  if (gt.pools.size > 20_000) gt.pools.clear();
  gt.pools.set(mint, { pool, at: Date.now() }); gt.poolsDirty = true;
  return { pool, later: false };
}
const TF: Record<number, [string, number]> = { 60: ["minute", 1], 300: ["minute", 5], 900: ["minute", 15], 3600: ["hour", 1], 14400: ["hour", 4], 86400: ["day", 1] };
const seriesFile = (key: string) => path.join(GT_DIR, key.replace(":", "-") + ".json");
/** Read at or after needFrom (so it joins our ticks without a hole) or within the last minute, and not too old. */
const usable = (c: Series | undefined, needFrom: number): boolean => !!c && Date.now() - c.at < SERIES_MS && (c.at >= needFrom || Date.now() - c.at < 60_000);

/** needFrom (ms): where our own ticks begin. later: the series could not be read now — ask again. */
/** hint: a pool we already know for this token (its graduation pool): saves the lookup call, which is half the cost of a first view. */
export function geckoBars(mint: string, interval: number, needFrom = Date.now(), hint: string | null = null, before?: number): Promise<{ bars: Bar[]; later: boolean }> {
  const tf = TF[interval];
  if (!tf) return Promise.resolve({ bars: [], later: false });
  const key = mint + ":" + interval + (before === undefined ? "" : ":" + before);
  const mem = gt.bars.get(key);
  if (mem && usable(mem, needFrom)) return Promise.resolve({ bars: mem.bars, later: false });
  const running = gt.busy.get(key);
  if (running) return running;
  const job = (async () => {
    let have = mem;
    if (!have && before === undefined) {
      try { const d = JSON.parse(await readFile(seriesFile(key), "utf8")) as Series; if (Array.isArray(d.bars) && d.at) { have = d; gt.bars.set(key, d); } } catch { /* nothing kept */ }
      if (have && usable(have, needFrom)) return { bars: have.bars, later: false };
    }
    const stale = have?.bars || [];
    const hinted = !!hint && !gt.pools.get(mint)?.pool && !gt.badHint.has(mint);
    const p = hinted ? { pool: hint, later: false } : await gtPool(mint);
    if (!p.pool) return { bars: stale, later: p.later };
    const j = await gtGet(`/networks/solana/pools/${p.pool}/ohlcv/${tf[0]}?aggregate=${tf[1]}&limit=1000&currency=usd&token=${mint}${before === undefined ? "" : "&before_timestamp=" + (before - 1)}`) as { data?: { attributes?: { ohlcv_list?: number[][] } } } | "later" | null;
    if (j === "later") return { bars: stale, later: true };
    // the index does not know the pool we guessed: next time it is asked which pool it does know
    if (!j) { if (hinted) { if (gt.badHint.size > 5000) gt.badHint.clear(); gt.badHint.add(mint); return { bars: stale, later: true }; } return { bars: stale, later: before !== undefined }; }
    const bars: Bar[] = (j.data?.attributes?.ohlcv_list || []).map((r) => ({ time: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] || 0, baseVolume: 0, count: 0 })).filter((b) => b.open > 0 && b.close > 0 && (before === undefined || b.time < before)).sort((a, b) => a.time - b.time);
    const series = { bars: bars.length ? bars : stale, at: Date.now() };
    if (gt.bars.size > 3000) for (const k of [...gt.bars.keys()].slice(0, 800)) gt.bars.delete(k);
    gt.bars.set(key, series);
    if (bars.length && before === undefined) void mkdir(GT_DIR, { recursive: true }).then(() => writeFile(seriesFile(key), JSON.stringify(series))).catch(() => undefined);
    return { bars: series.bars, later: false };
  })().catch(() => ({ bars: mem?.bars || [], later: false })).finally(() => gt.busy.delete(key));
  gt.busy.set(key, job);
  return job;
}

const wait = <T,>(p: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> =>
  Promise.race([p.then((value) => ({ done: true as const, value })), new Promise<{ done: false }>((r) => setTimeout(() => r({ done: false }), ms))]);

// Our node keeps about 15 hours of ledger. "No older signatures" only means "the token's first trade" when the
// token is younger than that; for anything older an empty or short list is the node's horizon, not the beginning.
const RETAIN_MS = 12 * 3600_000;

/**
 * History from before our own ticks: Jupiter's chart data first (fast, every timeframe, all pools), and the pool
 * index when Jupiter fails or does not chart the token.
 */
// a series is cleaned once: the readers hand back the same array until they read again (5 to 20 ms a thousand bars)
const CLEANED = new WeakMap<Bar[], Bar[]>();
function cleaned(bars: Bar[]): Bar[] {
  let c = CLEANED.get(bars);
  if (!c) { c = cleanOutside(bars); CLEANED.set(bars, c); }
  return c;
}
async function outsideBars(mint: string, interval: number, needFrom: number, hint: string | null, clean = false): Promise<{ bars: Bar[]; later: boolean }> {
  // Exact raw OHLCV for crypto/meme/DEX spot tokens; spread-cleaning only for scaled-UI tokenized equities.
  if (jupHasInterval(interval)) {
    const j = await jupBars(mint, interval, needFrom);
    if (j.ok && j.bars.length) return { bars: clean ? cleaned(j.bars) : j.bars, later: false };
  }
  const g = await geckoBars(mint, interval, needFrom, hint);
  return { bars: clean ? cleaned(g.bars) : g.bars, later: g.later };
}

/**
 * Strips unconfirmed single-bar router/arb outlier spikes while preserving authentic CEX/DEX price action.
 * Never alters normal wicks; only clamps extreme >22% single-candle deviations that adjacent bars contradict.
 */
function sanitizeSpikeBars(bars: Bar[]): Bar[] {
  if (bars.length < 3) return bars;
  const out: Bar[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!(b.open > 0 && b.close > 0 && b.high > 0 && b.low > 0)) continue;
    const prev = out[out.length - 1];
    const next = bars[i + 1];
    const ref = prev ? prev.close : next ? next.open : b.close;
    // Drop a lone corrupted bar whose entire body jumped >3x or <0.33x while next bar snaps right back
    if (prev && next) {
      const farFromPrev = b.close > prev.close * 2.5 || b.close < prev.close * 0.4;
      const nextNearPrev = next.close <= prev.close * 1.4 && next.close >= prev.close * 0.7;
      if (farFromPrev && nextNearPrev) continue;
    }
    const bodyHi = Math.max(b.open, b.close);
    const bodyLo = Math.min(b.open, b.close);
    const capHi = Math.max(bodyHi * 1.18, ref * 1.22);
    const capLo = Math.min(bodyLo * 0.82, ref * 0.78);
    const high = b.high > capHi ? bodyHi : b.high;
    const low = b.low < capLo ? bodyLo : b.low;
    out.push(high === b.high && low === b.low ? b : { ...b, high, low });
  }
  return out;
}

/**
 * Candles for a mint:
 *  1. Local Rust `et-spotfeed` (:8925) when running (<2ms in-memory Yellowstone PROCESSED OHLCV),
 *     stitched seamlessly onto CoinGecko Pro historical backfill when local coverage is <180 bars.
 *  2. Our own Yellowstone tape (`t.prints`) folded with exact raw OHLCV (scaled-UI stocks opt into trim/clean).
 *  3. Outside fallback only for history older than our node's coverage.
 */
export async function tokenCandles(mint: string, interval: number, pools: string[] = [], born: number | null = null) {
  const t = openTape(mint, pools);
  const isScaled = Boolean(t.scale && t.scale !== NO_SCALE);
  // Fast-path: always-on local Rust Yellowstone all-DEX indexer (et-spotfeed :8925)
  const sf = await spotfeedCandles(mint, interval, 1000);
  if (sf && sf.bars.length) {
    if (sf.solUsd && sf.solUsd > 0) {
      solUsdCache = { v: sf.solUsd, at: Date.now() };
      if (ROLE === "worker") webSol = { v: sf.solUsd, at: Date.now() };
    }
    const cleanSf = sanitizeSpikeBars(sf.bars);
    const own = foldPrints(t.prints, interval, 0, isScaled);
    let merged = own.length ? joinBars(own, cleanSf, Math.floor((t.prints[0]?.time || Date.now()) / 1000 / interval) * interval, interval) : cleanSf;
    // Stitch CoinGecko Pro historical bars before et-spotfeed's start so 1m/5m/15m/1h charts always show full depth
    if (merged.length < 180 && interval >= 60) {
      const oldestMs = (merged[0]?.time || Math.floor(Date.now() / 1000)) * 1000;
      const hist = await outsideBars(mint, interval, oldestMs, pools[0] || null, isScaled).catch(() => ({ bars: [] as Bar[], later: false }));
      if (hist.bars.length) {
        merged = joinBars(merged, hist.bars, merged[0]?.time || Math.floor(Date.now() / 1000), interval);
      }
    }
    return { bars: sanitizeSpikeBars(merged).slice(-5000), prints: t.prints.slice(-120), coverFrom: 0, complete: sf.complete, live: true, loading: false };
  }
  const started = Date.now();
  const BUDGET = 1100;
  const age = born ? started - born : Infinity;
  const young = age < 30 * 60_000;
  const whole = () => t.complete && age < RETAIN_MS;
  const from = () => (whole() ? 0 : t.coverFrom || t.prints[0]?.time || t.opened);
  const hint = pools[0] || null;   // the graduation pool when there is one, else the launch pool
  // older tokens: start the outside history now, beside our own load, instead of after it
  let hist: Promise<{ bars: Bar[]; later: boolean }> | null = !young && !whole() ? outsideBars(mint, interval, t.loaded ? from() : Date.now(), hint, isScaled) : null;
  // whichever comes first: our own ticks, or an outside series worth drawing while they load
  const early = hist ? hist.then((r) => (r.bars.length ? r : new Promise<never>(() => undefined))) : new Promise<never>(() => undefined);
  await Promise.race([wait(t.ready, BUDGET), early]);
  if (!hist && t.loaded && !whole()) hist = outsideBars(mint, interval, from(), hint, isScaled);
  let old: Bar[] = [], histPending = false;
  if (hist && !whole()) {
    const r = await wait(hist, Math.max(50, BUDGET - (Date.now() - started)));
    if (r.done) { old = r.value.bars; histPending = r.value.later; } else histPending = true;
  }
  // see features/charts/model/joinbars.ts for how the two series meet
  const cover = from();
  const wholeFrom = !cover ? 0 : Math.ceil(cover / 1000 / interval) * interval;
  const bars = joinBars(foldPrints(t.prints, interval, 0, isScaled), old, wholeFrom, interval);
  return { bars: bars.slice(-5000), prints: t.prints.slice(-120), coverFrom: cover, complete: whole(), live: geo.connected, loading: !t.loaded || histPending };
}

/** An exclusive, mint-specific history page. Recent node trades override an index only within our own coverage. */
export async function tokenCandlesBefore(mint: string, interval: number, before: number, born: number | null) {
  if (born && Math.floor(born / 1000 / interval) * interval >= before) return { bars: [], more: false };
  const sf = await spotfeedCandles(mint, interval, 1000, before);
  if (sf && sf.bars.length) {
    return { bars: sf.bars.slice(-1000), more: sf.bars.length > 0 && (!born || sf.bars[0].time > Math.floor(born / 1000 / interval) * interval) };
  }
  const tape = tapes.get(mint);
  const isScaled = Boolean(tape?.scale && tape.scale !== NO_SCALE);
  const own = tape ? foldPrints(tape.prints, interval, 0, isScaled).filter(b => b.time < before) : [];
  const complete = !!(tape?.complete && born && Date.now() - born < RETAIN_MS);
  const coverage = tape?.coverFrom ? Math.ceil(tape.coverFrom / 1000 / interval) * interval : Infinity;
  if (complete) return { bars: own.slice(-1000), more: own.length > 1000 };
  const j = await jupBars(mint, interval, Date.now(), before);
  let older = j.bars;
  if (!older.length) {
    const g = await geckoBars(mint, interval, 0, null, before);
    older = g.bars;
    if (!older.length && (g.later || !j.ok) && !own.length) throw Error("Spot history temporarily unavailable");
  }
  const bars = joinBars(own, isScaled ? cleaned(older) : older, coverage, interval).slice(-1000);
  return { bars, more: bars.length > 0 && (!born || bars[0].time > Math.floor(born / 1000 / interval) * interval) };
}

/** For a check without a live stream (TAPE_GAP_TEST=1 only): read the gap since `since` as if the stream had come back. */
export async function tapeFillGapForTest(since: number) { recovery.request(since); await recovery.run(Date.now(),null,fillGap); return tapeStatus().gaps; }
