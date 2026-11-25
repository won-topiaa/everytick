/**
 * Every holder of a token, from our own node: getProgramAccounts on the mint's token program, filtered to the mint,
 * reading only owner and amount from each account (features/asset/model/allholders.ts). Kept per mint for two
 * minutes; one read at a time per mint.
 *
 * The node answers this only with its token-mint account index switched on (agave --account-index spl-token-mint).
 * Without it the answer is `unavailable`, and the holders block keeps to the hundred largest. A token with more
 * holders than LIMIT (the source's count) is not read whole: the list would be too large to be worth it.
 */
import "server-only";
import { rpc, rpcOwn } from "../../../lib/server/rpc";
import { tokenHolders } from "./holders";
import { pageOf, rankAll, readSlices, summarize, type AllHolder, type AllHoldersPage, type AllSummary } from "@/features/asset/model/allholders";

const LIMIT = 150_000, FRESH_MS = 120_000;
const kept = new Map<string, { at: number; rows: AllHolder[] }>();
const inFlight = new Map<string, Promise<AllHolder[] | "unavailable" | "too-many">>();
let indexMissing = 0;

async function readAll(mint: string): Promise<AllHolder[] | "unavailable" | "too-many"> {
  const book = await tokenHolders(mint).catch(() => null);
  if (book?.count != null && book.count > LIMIT) return "too-many";
  const info = await rpc<{ value: { owner: string; data: { parsed?: { info?: { decimals?: number; supply?: string } } } } | null }>("getAccountInfo", [mint, { encoding: "jsonParsed" }], 8000);
  const program = info?.value?.owner;
  const decimals = info?.value?.data?.parsed?.info?.decimals;
  if (!program || decimals == null) throw new Error("That is not a token mint.");
  const supply = Number(info.value!.data.parsed!.info!.supply || 0) / 10 ** decimals;
  const filters: unknown[] = [{ memcmp: { offset: 0, bytes: mint } }];
  if (program === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") filters.unshift({ dataSize: 165 });
  if (Date.now() - indexMissing < 10 * 60_000) return "unavailable";
  let got: { account: { data: [string, string] } }[] | null | undefined;
  try { got = await rpcOwn("getProgramAccounts", [program, { encoding: "base64", dataSlice: { offset: 32, length: 40 }, filters, commitment: "confirmed" }], 30_000); }
  catch { got = null; }
  if (!Array.isArray(got)) { indexMissing = Date.now(); return "unavailable"; }
  const labels = new Map<string, string>();
  for (const h of book?.top || []) if (h.label) labels.set(h.address, h.label);
  return rankAll(readSlices(got), decimals, supply > 0 ? supply : null, labels);
}

// ---------- from our holder index (et-holders, next to the node) ----------
//
// Every token account of every mint, kept on disk from the node's snapshot and its live stream (holders/ in the repo).
// It answers any token, a million holders or not, one page at a time, and reads the rows it shows from the node
// before answering. Where it is not running (the standby) the connection is refused at once and the read above is
// used instead.
const HOLDERS_URL = process.env.HOLDERS_URL || "http://127.0.0.1:8920";
type IndexPage = { error?: string; holders: number; total: number; offset: number; rows: { rank: number; owner: string; raw: string }[]; median: string; top10: string; top100: string; all: string; whales: number; dust: number };
const mints = new Map<string, { at: number; decimals: number; supplyRaw: bigint }>();

async function mintFacts(mint: string) {
  const k = mints.get(mint);
  if (k && Date.now() - k.at < 300_000) return k;
  const info = await rpc<{ value: { data: { parsed?: { info?: { decimals?: number; supply?: string } } } } | null }>("getAccountInfo", [mint, { encoding: "jsonParsed" }], 8000);
  const d = info?.value?.data?.parsed?.info;
  if (d?.decimals == null) throw new Error("That is not a token mint.");
  const f = { at: Date.now(), decimals: d.decimals, supplyRaw: BigInt(d.supply || "0") };
  mints.set(mint, f);
  if (mints.size > 500) mints.delete(mints.keys().next().value as string);
  return f;
}

async function fromIndex(mint: string, offset: number, limit: number, q: string): Promise<AllHoldersPage | "loading" | null> {
  const f = await mintFacts(mint);
  const book = await tokenHolders(mint).catch(() => null);
  const labels = new Map<string, string>();
  for (const h of book?.top || []) if (h.label) labels.set(h.address, h.label);
  // a name typed in the find field finds the address it belongs to
  const named = q ? [...labels].find(([, l]) => l.toLowerCase().includes(q.toLowerCase()))?.[0] : undefined;
  const url = `${HOLDERS_URL}/holders/${mint}?offset=${offset}&limit=${limit}&q=${encodeURIComponent(named || q)}&whale=${f.supplyRaw / 100n}`;
  let j: IndexPage;
  try { j = await fetch(url, { signal: AbortSignal.timeout(20_000), cache: "no-store" }).then((r) => r.json()); }
  catch { return null; }
  if (j.error === "loading") return "loading";
  if (j.error || !Array.isArray(j.rows)) return null;
  const scale = 10 ** f.decimals, supply = Number(f.supplyRaw) / scale;
  const amt = (raw: string) => Number(BigInt(raw)) / scale;
  const share = (raw: string) => (supply > 0 ? amt(raw) / supply : null);
  const rows: AllHolder[] = j.rows.map((r) => ({ rank: r.rank, address: r.owner, amount: amt(r.raw), share: share(r.raw), label: labels.get(r.owner) || null }));
  const summary: AllSummary | null = j.holders ? { holders: j.holders, median: amt(j.median), whales: supply > 0 ? j.whales : 0, top10: share(j.top10), top100: share(j.top100), dust: j.dust } : null;
  return { mint, total: j.total, rows, offset, summary: q ? null : summary, at: Date.now() };
}

export async function allHolders(mint: string, offset: number, limit: number, q: string): Promise<AllHoldersPage | { mint: string; unavailable: "index" | "too-many" | "loading"; count: number | null }> {
  const ix = await fromIndex(mint, offset, limit, q).catch(() => null);
  if (ix === "loading") return { mint, unavailable: "loading", count: (await tokenHolders(mint).catch(() => null))?.count ?? null };
  if (ix) return ix;
  let k = kept.get(mint);
  if (!k || Date.now() - k.at > FRESH_MS) {
    let p = inFlight.get(mint);
    if (!p) { p = readAll(mint).finally(() => inFlight.delete(mint)); inFlight.set(mint, p); }
    const r = await p;
    if (r === "unavailable" || r === "too-many") {
      const count = (await tokenHolders(mint).catch(() => null))?.count ?? null;
      return { mint, unavailable: r === "unavailable" ? "index" : "too-many", count };
    }
    k = { at: Date.now(), rows: r };
    kept.set(mint, k);
    if (kept.size > 50) kept.delete(kept.keys().next().value as string);
  }
  const page = pageOf(k.rows, offset, limit, q);
  return { mint, total: page.total, rows: page.rows, offset, summary: q ? null : summarize(k.rows), at: k.at };
}
