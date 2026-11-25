/** The rule behind the Jupiter budget, kept pure so it can be tested: who may call, given the calls already made. */
export interface JupLimit { windowMs: number; all: number; ask: number; bg: number }
/**
 * bg: indexing loops. ask: something a visitor is waiting for (a search, a token page). trade: a quote or a swap.
 * Each may fill the window further than the one before it, so a loop can never take the slot a person needs.
 */
export type JupKind = "trade" | "ask" | "bg";

export function jupAllowed(kind: JupKind, calls: number[], now: number, pauseUntil: number, limit: JupLimit): boolean {
  let inWindow = 0;
  for (const t of calls) if (now - t < limit.windowMs) inWindow += 1;
  // after a 429 the window is spent: only a trade is worth trying before it resets
  if (kind !== "trade" && now < pauseUntil) return false;
  return inWindow < (kind === "bg" ? limit.bg : kind === "ask" ? limit.ask : limit.all);
}
