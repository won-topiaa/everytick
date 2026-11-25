/**
 * Which pools a token's tape listens on (tested). A swap routed through a pool does not always name the token's
 * mint among its accounts (Raydium v4 and Orca's first swap instruction move tokens with plain Transfer, which
 * takes no mint), so a tape that listens on the mint and one or two pools misses every trade made elsewhere.
 * Measured on WIF, 16 Nov 2026, every transaction of the last 30 minutes read and priced by tapeparse.ts: the
 * mint's own list held 36 of the 113 priced trades, the other 77 were named only by a pool; one-minute bars
 * without a trade fell from 14 of 29 to 9 of 29 when the pools were read too. The 9 left are minutes in which
 * nothing over $0.50 traded (the 128 other transactions were bots cycling a few cents of WIF through three pools,
 * which tapeparse leaves out as dust). The live chart had 31 of the last 59 minutes empty.
 * So the pools that carry the trading are listened on too: the busiest by 24 h volume, up to MAX, skipping ones
 * too quiet to matter.
 */
export const MAX_TAPE_POOLS = 6;

export interface PoolVolume { id: string; volume24hUsd: number }

/** the pools to add to the ones a tape has: busiest first, each carrying at least 1% of the volume (and $100) */
export function busiestPools(have: readonly string[], pools: readonly PoolVolume[], mint: string, max = MAX_TAPE_POOLS): string[] {
  const real = pools.filter((p) => p.id && p.id !== mint);
  const total = real.reduce((s, p) => s + (p.volume24hUsd > 0 ? p.volume24hUsd : 0), 0);
  const floor = Math.max(100, total * 0.01);
  const room = Math.max(0, max - have.length);
  return real.filter((p) => !have.includes(p.id) && p.volume24hUsd >= floor).sort((a, b) => b.volume24hUsd - a.volume24hUsd).slice(0, room).map((p) => p.id);
}

/**
 * From when a history read across several addresses holds every trade: a list that came back full (its page
 * limit) reaches back only to its own oldest entry, and before that its trades are missing, so the history is
 * whole only from the latest of those cut-offs — and from the oldest entry kept when the merged list was cut.
 */
export function wholeFrom(lists: { full: boolean; oldestMs: number | null }[], keptOldestMs: number | null, cutKept: boolean): number | null {
  let from: number | null = null;
  const later = (x: number | null) => { if (x != null && (from == null || x > from)) from = x; };
  for (const l of lists) if (l.full) later(l.oldestMs);
  if (cutKept) later(keptOldestMs);
  return from;
}
