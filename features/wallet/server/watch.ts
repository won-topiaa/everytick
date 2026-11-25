/**
 * Followed wallets, live: a page names the wallets it follows (/api/tokens/wallets/stream), they are added to the
 * node's live transaction stream (the same Yellowstone stream the token tapes read, as its own filter), and every
 * transaction of one of them is read into a move (features/wallet/model/watch.ts) and sent to the pages following
 * it, the slot it lands in. At most 1000 wallets across all pages (the stream's limit for one filter).
 *
 * The stream lives in features/spot/server/tokentape.ts; this module only keeps who follows whom, so the two do not
 * import each other: the tape asks `watchedWallets()` when it writes its filters and hands transactions to
 * `walletTx`, and this module tells it to write again through `onWatchChange`.
 */
import "server-only";
import { moveOf, type WalletMove } from "@/features/wallet/model/watch";
import type { Norm } from "@/features/spot/model/tapeparse";

type Listener = (m: WalletMove) => void;
type St = { by: Map<string, Set<Listener>>; changed: (() => void) | null; sent: number; late: number; told: Map<string, Set<string>> };
const g = globalThis as unknown as { __etWatch?: St };
const st = (g.__etWatch ??= { by: new Map(), changed: null, sent: 0, late: 0, told: new Map() });
st.told ??= new Map(); st.late ??= 0;
const MAX = 1000;

export function watchedWallets(): string[] { return [...st.by.keys()].slice(0, MAX); }
export function onWatchChange(fn: () => void) { st.changed = fn; }
export function watchStatus() { return { wallets: st.by.size, sent: st.sent, late: st.late }; }

/** Each wallet's last signatures told, so a move the stream and the history both deliver is said once. */
function fresh(wallet: string, sig: string): boolean {
  let set = st.told.get(wallet);
  if (!set) { set = new Set(); st.told.set(wallet, set); }
  if (set.has(sig)) return false;
  set.add(sig);
  if (set.size > 300) { const first = set.values().next().value; if (first) set.delete(first); }
  return true;
}

/** Follow these wallets; returns the way to stop. */
export function follow(wallets: string[], fn: Listener): () => void {
  let grew = false;
  for (const w of wallets) {
    let set = st.by.get(w);
    if (!set) { if (st.by.size >= MAX) continue; set = new Set(); st.by.set(w, set); grew = true; }
    set.add(fn);
  }
  if (grew) st.changed?.();
  return () => {
    let shrank = false;
    for (const w of wallets) { const set = st.by.get(w); if (!set) continue; set.delete(fn); if (!set.size) { st.by.delete(w); st.told.delete(w); shrank = true; } }
    if (shrank) st.changed?.();
  };
}

/** A transaction from the stream that touches a followed wallet. */
export function walletTx(n: Norm) {
  const seen = new Set<string>();
  for (const k of n.keys) {
    if (seen.has(k)) continue; seen.add(k);
    const set = st.by.get(k);
    if (!set?.size) continue;
    if (!fresh(k, n.sig)) continue;
    const m = moveOf(n, k);
    if (!m) continue;
    st.sent++;
    for (const fn of set) { try { fn(m); } catch { /* one page's trouble is its own */ } }
  }
}

type Sig = { signature: string; err: unknown; blockTime: number | null };
/**
 * While the live stream is away, and once after it is back (features/spot/server/tokentape.ts, "gaps"): each followed
 * wallet's transactions since `since` are read from its history and told like live ones, oldest first. A move told
 * more than a few seconds after it happened carries its own time, and the page says how long ago it was.
 */
export async function catchUpWallets(since: number, list: (wallet: string) => Promise<Sig[]>, read: (sigs: string[], each: (n: Norm) => void) => Promise<string[]>) {
  for (const w of watchedWallets()) {
    const sigs = (await list(w).catch(() => [] as Sig[])).filter((x) => !x.err && (x.blockTime == null || x.blockTime * 1000 >= since) && !st.told.get(w)?.has(x.signature)).map((x) => x.signature);
    if (!sigs.length) continue;
    const got: Norm[] = [];
    await read(sigs, (n) => { got.push(n); });
    for (const n of got.sort((a, b) => a.time - b.time)) {
      const before = st.sent;
      walletTx(n);
      if (st.sent > before) st.late++;
    }
  }
}
