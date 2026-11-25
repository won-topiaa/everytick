/**
 * Every holder of a token, read from the chain: each token account of the mint gives its owner and its balance (the
 * 40 bytes from offset 32 of an SPL token account: owner, then a little-endian u64 amount). One owner with several
 * accounts is one holder. Pure (tested); the reading is features/asset/server/allholders.ts.
 */
export interface AllHolder { rank: number; address: string; amount: number; share: number | null; label: string | null }
export interface AllHoldersPage { mint: string; total: number; rows: AllHolder[]; offset: number; summary: AllSummary | null; tooMany?: boolean; count?: number | null; at: number }
export interface AllSummary { holders: number; median: number; whales: number; top10: number | null; top100: number | null; dust: number }

/** owner → raw amount, from the base64 data slices (owner 32 bytes, amount 8 bytes LE) of a mint's token accounts */
export function readSlices(rows: { account: { data: [string, string] | string[] } }[]): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const r of rows) {
    const b64 = r.account?.data?.[0];
    if (!b64) continue;
    const buf = Buffer.from(b64, "base64");
    if (buf.length < 40) continue;
    const amount = buf.readBigUInt64LE(32);
    if (amount === 0n) continue;
    const owner = b58(buf.subarray(0, 32));
    out.set(owner, (out.get(owner) || 0n) + amount);
  }
  return out;
}

/** Largest first, with each one's share of the supply; `labels` names the addresses we know (pools, exchanges…). */
export function rankAll(owners: Map<string, bigint>, decimals: number, supply: number | null, labels: Map<string, string>): AllHolder[] {
  const scale = 10 ** decimals;
  const rows = [...owners].map(([address, raw]) => ({ address, raw })).sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));
  return rows.map((r, i) => { const amount = Number(r.raw) / scale; return { rank: i + 1, address: r.address, amount, share: supply && supply > 0 ? amount / supply : null, label: labels.get(r.address) || null }; });
}

/** What the whole list says: how many hold, the middle holding, how many hold 1% or more, the top ten's and hundred's
 * share, and how many hold less than a thousandth of the median (dust). */
export function summarize(rows: AllHolder[]): AllSummary | null {
  if (!rows.length) return null;
  const median = rows[Math.floor(rows.length / 2)].amount;
  const sum = (n: number) => rows.slice(0, n).reduce((s, r) => s + (r.share ?? 0), 0);
  const hasShare = rows[0].share != null;
  return { holders: rows.length, median, whales: rows.filter((r) => (r.share ?? 0) >= 0.01).length, top10: hasShare ? sum(10) : null, top100: hasShare ? sum(100) : null, dust: rows.filter((r) => r.amount < median / 1000).length };
}

/** One page of the list, optionally only the addresses that start with `q` (case as typed). */
export function pageOf(rows: AllHolder[], offset: number, limit: number, q: string): { rows: AllHolder[]; total: number } {
  const hit = q ? rows.filter((r) => r.address.startsWith(q) || (r.label && r.label.toLowerCase().includes(q.toLowerCase()))) : rows;
  return { rows: hit.slice(Math.max(0, offset), Math.max(0, offset) + Math.min(500, Math.max(1, limit))), total: hit.length };
}

const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** base58 of 32 bytes (no dependency, so the model runs anywhere) */
export function b58(bytes: Uint8Array): string {
  let n = 0n;
  for (const x of bytes) n = n * 256n + BigInt(x);
  let s = "";
  while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
  for (const x of bytes) { if (x !== 0) break; s = "1" + s; }
  return s;
}
