/**
 * Token-2022's ScaledUiAmount: a mint can say that one base unit shows as `multiplier` units (xStocks and Ondo
 * carry splits and dividends this way; NVDAx showed 1.0017 on 17 Nov 2026). The RPC's parsed `uiAmount` already
 * applies it, but a transaction moves raw base units. Turning a shown amount back into raw units by the decimals
 * alone asks for more than the wallet holds (selling "all" of a share failed by the multiplier). Pure.
 */
type ScaledExt = { extension?: string; state?: { multiplier?: string | number; newMultiplier?: string | number; newMultiplierEffectiveTimestamp?: number } };

/** the multiplier in force now, from a jsonParsed mint's extensions (1 for a mint without one) */
export function uiMultiplier(extensions: ScaledExt[] | null | undefined, nowSec = Math.floor(Date.now() / 1000)): number {
  const s = (extensions || []).find((e) => e?.extension === "scaledUiAmountConfig")?.state;
  if (!s) return 1;
  const now = Number(s.multiplier), next = Number(s.newMultiplier), at = Number(s.newMultiplierEffectiveTimestamp);
  const m = at > 0 && nowSec >= at && next > 0 ? next : now;
  return Number.isFinite(m) && m > 0 ? m : 1;
}

/** shown units → raw base units, never more than shown (floored) */
export function rawOf(ui: number, decimals: number, multiplier = 1): bigint {
  if (!(ui > 0) || !(multiplier > 0)) return 0n;
  return BigInt(Math.floor((ui / multiplier) * 10 ** decimals));
}

/** raw base units → shown units */
export function uiOf(raw: bigint | string | number, decimals: number, multiplier = 1): number {
  return (Number(raw) / 10 ** decimals) * multiplier;
}
