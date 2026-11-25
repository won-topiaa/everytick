/**
 * Token-2022 "scaled UI amount": a mint can carry a multiplier that turns raw balances into displayed ones — how
 * tokenized shares do splits and accruals without moving anyone's tokens. PreStocks' ANTHROPIC went to ×10 on
 * 5 Nov 2026; xStocks creep up by fractions of a percent.
 *
 * Wallets, explorers and Jupiter quote such a token per displayed unit. A transaction's balances are raw. A price
 * worked out from raw balances is therefore too high by exactly the multiplier, and mixing it with a displayed
 * price draws a chart that jumps by that factor. Everything that prices a token from chain balances must pass
 * through here.
 *
 * The mint account is the authority: its scaledUiAmountConfig extension holds the multiplier in force, and the
 * next one with the time it takes effect.
 */
export interface UiScale {
  multiplier: number;
  /** takes over from `multiplier` at `nextAt` */
  next: number;
  /** ms since epoch; 0 when no change is scheduled */
  nextAt: number;
}
export const NO_SCALE: UiScale = { multiplier: 1, next: 1, nextAt: 0 };

const factor = (v: unknown): number => { const n = typeof v === "string" || typeof v === "number" ? Number(v) : NaN; return Number.isFinite(n) && n > 0 ? n : 1; };

/**
 * From a mint account as getAccountInfo returns it with jsonParsed encoding (the `value` object).
 * A mint without the extension — every ordinary SPL token — is unscaled.
 */
export function readUiScale(account: unknown): UiScale {
  const ext = (account as { data?: { parsed?: { info?: { extensions?: unknown } } } } | null)?.data?.parsed?.info?.extensions;
  if (!Array.isArray(ext)) return NO_SCALE;
  const cfg = ext.find((e): e is { extension: string; state: Record<string, unknown> } => !!e && (e as { extension?: unknown }).extension === "scaledUiAmountConfig" && typeof (e as { state?: unknown }).state === "object");
  if (!cfg || !cfg.state) return NO_SCALE;
  const at = Number(cfg.state.newMultiplierEffectiveTimestamp);
  return { multiplier: factor(cfg.state.multiplier), next: factor(cfg.state.newMultiplier), nextAt: Number.isFinite(at) && at > 0 ? at * 1000 : 0 };
}

/**
 * The multiplier in force at a moment (ms).
 *
 * For a chart, ask it for *now* and apply that to the whole history: a multiplier change is a split, and a chart
 * is split-adjusted — pricing old trades with the old multiplier would draw the split as a crash. (Jupiter's
 * series, which our own history joins, is adjusted the same way.)
 */
export function multAt(s: UiScale, timeMs: number): number {
  return s.nextAt > 0 && timeMs >= s.nextAt ? s.next : s.multiplier;
}
/** True when the token needs no scaling at any time. */
export const unscaled = (s: UiScale) => s.multiplier === 1 && (s.nextAt === 0 || s.next === 1);
