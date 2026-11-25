/**
 * The house: what everytick has earned and from whom, read from the chain (tested).
 *
 * Every fee we take lands as a SOL transfer to the treasury inside the trader's own transaction — a swap through
 * Jupiter (0.7%), a perp order through Jupiter Perps or GMX-Solana (our venue fee) — or accrues to our builder
 * account on Phoenix (2 bps). The treasury's transactions are public, so the page is a reading of them, and anyone
 * can check it: each row carries its signature.
 */
export const JUPITER_SWAP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export const JUPITER_PERPS = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
export const GMX_SOLANA = "Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo";

export type FeeKind = "swap" | "perps-jupiter" | "perps-gmx" | "other";
export const KIND_NAME: Record<FeeKind | "perps-phoenix", string> = { swap: "Token swaps", "perps-jupiter": "Perps on Jupiter", "perps-gmx": "Perps on GMX", "perps-phoenix": "Perps on Phoenix", other: "Other" };

/** One fee that reached the treasury. `notionalUsd` is the trade it was taken on, worked back from the rate. */
export interface FeeRow { sig: string; at: number; wallet: string; kind: FeeKind; lamports: number; usd: number; notionalUsd: number | null }

/** What one treasury transaction says, from the node's getTransaction (json encoding). Null when it paid us nothing. */
export function readFee(tx: unknown, treasury: string, solUsd: number, rates: { swapBps: number; venueBps: number }): FeeRow | null {
  const t = tx as { blockTime?: number; transaction?: { signatures?: string[]; message?: { accountKeys?: (string | { pubkey: string })[] } }; meta?: { err?: unknown; preBalances?: number[]; postBalances?: number[]; loadedAddresses?: { writable?: string[]; readonly?: string[] } } };
  if (!t?.meta || t.meta.err || !t.transaction?.message?.accountKeys || !t.blockTime) return null;
  const keys = [...t.transaction.message.accountKeys.map((k) => (typeof k === "string" ? k : k.pubkey)), ...(t.meta.loadedAddresses?.writable || []), ...(t.meta.loadedAddresses?.readonly || [])];
  const i = keys.indexOf(treasury);
  if (i < 0) return null;
  const lamports = (t.meta.postBalances?.[i] ?? 0) - (t.meta.preBalances?.[i] ?? 0);
  // money leaving the treasury (a payout, a transfer out) is not a fee
  if (!(lamports > 0) || keys[0] === treasury) return null;
  const kind: FeeKind = keys.includes(JUPITER_PERPS) ? "perps-jupiter" : keys.includes(GMX_SOLANA) ? "perps-gmx" : keys.includes(JUPITER_SWAP) ? "swap" : "other";
  const usd = (lamports / 1e9) * solUsd;
  const bps = kind === "swap" ? rates.swapBps : kind === "other" ? 0 : rates.venueBps;
  return { sig: t.transaction.signatures?.[0] || "", at: t.blockTime * 1000, wallet: keys[0], kind, lamports, usd, notionalUsd: bps > 0 ? usd / (bps / 10_000) : null };
}

export interface HouseNumbers {
  feesUsd: number;
  bySource: { kind: FeeKind | "perps-phoenix"; feesUsd: number; volumeUsd: number | null; trades: number | null; bps: number | null }[];
  volumeUsd: number;
  trades: number;
  wallets: { day: number; week: number; all: number };
  /** running totals since the first fee, one point an hour (a day past 30 days), oldest first: fees $, volume $, trades */
  series: { t: number; v: number; vol: number; n: number }[];
  tape: FeeRow[];
}

/** Everything the page shows, from the rows (and Phoenix's builder total, which arrives as one figure). */
export function sum(rows: FeeRow[], now: number, phoenix: { feesUsd: number; bps: number } | null, rates: { swapBps: number; venueBps: number }): HouseNumbers {
  const sorted = [...rows].sort((a, b) => a.at - b.at);
  const kinds: FeeKind[] = ["swap", "perps-jupiter", "perps-gmx"];
  const bySource: HouseNumbers["bySource"] = kinds.map((k) => {
    const of = sorted.filter((r) => r.kind === k);
    return { kind: k, feesUsd: of.reduce((s, r) => s + r.usd, 0), volumeUsd: of.reduce((s, r) => s + (r.notionalUsd || 0), 0), trades: of.length, bps: k === "swap" ? rates.swapBps : rates.venueBps };
  });
  if (phoenix) bySource.push({ kind: "perps-phoenix", feesUsd: phoenix.feesUsd, volumeUsd: phoenix.bps > 0 ? phoenix.feesUsd / (phoenix.bps / 10_000) : null, trades: null, bps: phoenix.bps });
  const other = sorted.filter((r) => r.kind === "other");
  if (other.length) bySource.push({ kind: "other", feesUsd: other.reduce((s, r) => s + r.usd, 0), volumeUsd: null, trades: other.length, bps: null });
  const seen = (ms: number) => new Set(sorted.filter((r) => now - r.at <= ms).map((r) => r.wallet)).size;
  // the line: an hour a point for the last 30 days, a day a point before; the last point is now
  const series: { t: number; v: number; vol: number; n: number }[] = [];
  let acc = 0, vol = 0, k = 0;
  const first = sorted[0]?.at ?? now;
  const HOUR = 3_600_000, DAY = 24 * HOUR;
  for (let t = Math.floor(first / HOUR) * HOUR; t <= now; t += now - t > 30 * DAY ? DAY : HOUR) {
    while (k < sorted.length && sorted[k].at < t + 1) { acc += sorted[k].usd; vol += sorted[k].notionalUsd || 0; k++; }
    series.push({ t, v: acc, vol, n: k });
  }
  while (k < sorted.length) { acc += sorted[k].usd; vol += sorted[k].notionalUsd || 0; k++; }
  series.push({ t: now, v: acc, vol, n: k });
  const feesUsd = bySource.reduce((s, x) => s + x.feesUsd, 0);
  return {
    feesUsd, bySource,
    volumeUsd: bySource.reduce((s, x) => s + (x.volumeUsd || 0), 0),
    trades: sorted.length,
    wallets: { day: seen(DAY), week: seen(7 * DAY), all: new Set(sorted.map((r) => r.wallet)).size },
    series, tape: sorted.slice(-25).reverse(),
  };
}
