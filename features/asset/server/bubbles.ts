/**
 * Our bubble map of a token (features/asset/model/bubbles.ts): its 60 largest holders, and for each, read from the
 * chain through our history lanes:
 *   - its funder: who paid for its first transaction (only for a wallet with under 1,000 transactions, where the
 *     first one is in reach; a busy wallet's funder is left unknown rather than guessed);
 *   - its last 8 transactions: any of the token or SOL moving between it and another of the largest holders.
 * Built in the background (a minute or so), kept 30 minutes; the answer says "being read" meanwhile.
 */
import "server-only";
import { signaturesDeep, txDeep } from "@/lib/server/rpc";
import { tokenHolders } from "@/features/asset/server/holders";
import { cluster, summarize, type BLink, type BubbleMap } from "@/features/asset/model/bubbles";

const READ = 60, RECENT = 8, KEEP_MS = 30 * 60_000, AT_ONCE = 6;
type Tx = { transaction?: { message?: { accountKeys?: (string | { pubkey: string })[] } }; meta?: { preBalances?: number[]; postBalances?: number[]; preTokenBalances?: Tb[]; postTokenBalances?: Tb[]; loadedAddresses?: { writable?: string[]; readonly?: string[] } } };
type Tb = { accountIndex: number; mint: string; owner?: string; uiTokenAmount?: { amount?: string } };
const g = globalThis as unknown as { __etBubbles?: Map<string, { at: number; map: BubbleMap | null; pending: Promise<void> | null }> };
const cache = (g.__etBubbles ??= new Map());

const keysOf = (t: Tx) => [...(t.transaction?.message?.accountKeys || []).map((k) => (typeof k === "string" ? k : k.pubkey)), ...(t.meta?.loadedAddresses?.writable || []), ...(t.meta?.loadedAddresses?.readonly || [])];

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]).catch(() => null as R); } }));
  return out;
}

/** who paid for this wallet's first transaction, when its first transaction can be reached */
async function funderOf(addr: string, known: boolean): Promise<{ funder: string | null; recent: string[] }> {
  const list = await signaturesDeep(addr, known ? RECENT : 1000, null).catch(() => null);
  const sigs = list?.sigs || [];
  const recent = sigs.filter((s) => !s.err).slice(0, RECENT).map((s) => s.signature);
  if (known || !list?.whole || sigs.length >= 1000 || !sigs.length) return { funder: null, recent };
  const first = sigs[sigs.length - 1];
  const t = await txDeep<Tx>(first.signature, { maxSupportedTransactionVersion: 0, encoding: "json" }, first.blockTime ?? null).catch(() => null);
  if (!t) return { funder: null, recent };
  const keys = keysOf(t), pre = t.meta?.preBalances || [], post = t.meta?.postBalances || [];
  // the one whose SOL went down the most, other than the wallet itself (usually the payer)
  let best: string | null = null, drop = 0;
  keys.forEach((k, i) => { const d = (pre[i] ?? 0) - (post[i] ?? 0); if (k !== addr && d > drop) { drop = d; best = k; } });
  return { funder: best, recent };
}

/** the token or SOL moving between two of the holders in this transaction */
function linksIn(t: Tx, mint: string, holders: Set<string>): BLink[] {
  const out: BLink[] = [];
  const tok = new Map<string, bigint>();
  for (const [list, sign] of [[t.meta?.preTokenBalances, -1n], [t.meta?.postTokenBalances, 1n]] as const) for (const b of list || []) {
    if (b.mint !== mint || !b.owner || !holders.has(b.owner)) continue;
    tok.set(b.owner, (tok.get(b.owner) || 0n) + sign * BigInt(b.uiTokenAmount?.amount || "0"));
  }
  const ups = [...tok].filter(([, d]) => d > 0n).map(([o]) => o), downs = [...tok].filter(([, d]) => d < 0n).map(([o]) => o);
  for (const a of downs) for (const b of ups) if (a !== b) out.push({ a, b, kind: "token" });
  const keys = keysOf(t), pre = t.meta?.preBalances || [], post = t.meta?.postBalances || [];
  const solUp: string[] = [], solDown: string[] = [];
  keys.forEach((k, i) => { if (!holders.has(k)) return; const d = (post[i] ?? 0) - (pre[i] ?? 0); if (d > 1_000_000) solUp.push(k); else if (d < -1_000_000) solDown.push(k); });
  for (const a of solDown) for (const b of solUp) if (a !== b) out.push({ a, b, kind: "sol" });
  return out;
}

async function build(mint: string): Promise<BubbleMap> {
  const book = await tokenHolders(mint, READ);
  const top = (book.top || []).filter((h) => h.share != null).slice(0, READ);
  const holders = new Set(top.map((h) => h.address));
  const wallets = top.filter((h) => h.kind === "wallet" || h.kind === "named");
  const reads = await pool(wallets, AT_ONCE, async (h) => ({ address: h.address, ...(await funderOf(h.address, !!h.funder)) }));
  // the holder source's funder first; what we read from the chain fills the ones it leaves unknown
  const funder = new Map(top.map((h) => [h.address, h.funder || null] as [string, string | null]));
  for (const r of reads) if (r && !funder.get(r.address) && r.funder) funder.set(r.address, r.funder);
  const recent = [...new Set(reads.filter(Boolean).flatMap((r) => r.recent))];
  const txs = await pool(recent, AT_ONCE, (s) => txDeep<Tx>(s, { maxSupportedTransactionVersion: 0, encoding: "json" }, null));
  const seen = new Set<string>(), links: BLink[] = [];
  for (const t of txs) if (t) for (const l of linksIn(t, mint, holders)) { const k = [l.a, l.b].sort().join("|") + l.kind; if (!seen.has(k)) { seen.add(k); links.push(l); } }
  // a funder that is itself one of the holders is also a link
  for (const [a, f] of funder) if (f && holders.has(f)) links.push({ a: f, b: a, kind: "funder" });
  const { nodes, links: drawn, clusters } = cluster(top.map((h) => ({ address: h.address, share: h.share as number, kind: h.kind, label: h.label ?? null, funder: h.kind === "wallet" || h.kind === "named" ? funder.get(h.address) ?? null : null })), links);
  return { mint, nodes, links: drawn, clusters, at: Date.now(), read: top.length, summary: summarize(clusters, top.length) };
}

/** The map, or null while it is being read for the first time (it is then being built). */
export function bubbleMap(mint: string): BubbleMap | null {
  const c = cache.get(mint);
  if (c?.map && Date.now() - c.at < KEEP_MS) return c.map;
  if (!c?.pending) {
    const entry = { at: c?.at || 0, map: c?.map || null, pending: null as Promise<void> | null };
    entry.pending = build(mint).then((m) => { entry.map = m; entry.at = Date.now(); }).catch(() => undefined).finally(() => { entry.pending = null; });
    cache.set(mint, entry);
    if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  }
  return c?.map || null;
}
