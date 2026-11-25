/**
 * What the trader did with the copilot's warnings, kept on their device: the switch, the rules they silenced, and per
 * rule how often a warning was shown, how often its fix was taken, and how often the order was sent with the warning
 * still up. This is the learning loop's record: it says which warnings a trader acts on and which they wave through,
 * before any threshold is moved for them (the record's own rule: nothing is concluded from fewer than 20).
 */
import type { RuleId } from "./copilot.ts";

export interface Tally { shown: number; applied: number; sent: number }
export interface CopilotState { on: boolean; muted: RuleId[]; tally: Partial<Record<RuleId, Tally>> }
export const EMPTY: CopilotState = { on: true, muted: [], tally: {} };

export function read(raw: string | null): CopilotState {
  try {
    const j = JSON.parse(raw || "null");
    if (!j || typeof j !== "object") return EMPTY;
    return { on: j.on !== false, muted: Array.isArray(j.muted) ? j.muted.filter((x: unknown) => typeof x === "string") : [], tally: j.tally && typeof j.tally === "object" ? j.tally : {} };
  } catch { return EMPTY; }
}

export function count(s: CopilotState, id: RuleId, what: keyof Tally): CopilotState {
  const t = s.tally[id] || { shown: 0, applied: 0, sent: 0 };
  return { ...s, tally: { ...s.tally, [id]: { ...t, [what]: t[what] + 1 } } };
}
export const mute = (s: CopilotState, id: RuleId): CopilotState => (s.muted.includes(id) ? s : { ...s, muted: [...s.muted, id] });
export const unmuteAll = (s: CopilotState): CopilotState => ({ ...s, muted: [] });
export const setOn = (s: CopilotState, on: boolean): CopilotState => ({ ...s, on });
