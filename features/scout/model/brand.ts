/**
 * The name of the assistant and its token board ("Ask Scout", "Scout take", the Scout tab).
 * It was "Pulse" until 2026-11-11; two larger Solana terminals use that name. Change it here and nowhere else.
 * Internal identifiers (PulseDock, features/scout/model/pulse.ts, /api/tokens/pulse, .pulse-* classes, saved-state keys) keep
 * the old word on purpose: renaming them would only break saved workspaces and links.
 */
export const AGENT = "Scout";
