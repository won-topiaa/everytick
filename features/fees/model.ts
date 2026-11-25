/**
 * everytick's fees, in one place. Two numbers, one per kind of trade, the same on every venue:
 *   a token swap   0.70 % of the SOL side, taken in SOL inside the same transaction
 *   a perp order   0.02 % of the order's size, on fills that take liquidity
 * The server can still be told otherwise (SWAP_FEE_BPS, VENUE_FEE_BPS; on Phoenix the rate is the one our builder
 * account stores on chain), so the amount a trader is shown always comes from the quote or the venue, never from
 * here. These are the defaults, and what the docs say.
 *
 * The owner's rule (2026-11-14): cheaper than Axiom at every one of its tiers, and one fee, not several.
 * Axiom's fee page lists a net fee of 0.95 % at its first tier down to 0.75 % at its highest.
 */
export const SWAP_FEE_BPS = 70;
export const PERP_FEE_BPS = 2;
export const AXIOM_LOWEST_NET_BPS = 75;

export const pctOf = (bps: number) => (bps / 100).toFixed(bps % 10 === 0 ? 1 : 2).replace(/\.0$/, "") + "%";

/**
 * One fee line for a perp order: what the venue takes and what we take, added, as an amount and as a rate of the
 * order's size. `parts` says how it adds up, for the line's tooltip.
 */
export function oneFee(notional: number | null, venueRate: number, ourBps: number | null, takes: boolean): { usd: number | null; rate: number; parts: string } {
  const ours = takes && ourBps != null && ourBps > 0 ? ourBps / 10_000 : 0, rate = Math.max(0, venueRate || 0) + ours;
  const pct = (r: number) => (r * 100).toFixed(3).replace(/0$/, "") + "%";
  return { usd: notional != null && notional > 0 ? notional * rate : null, rate, parts: "Venue " + pct(Math.max(0, venueRate || 0)) + " + everytick " + pct(ours) };
}
