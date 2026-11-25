/**
 * The one thing to know about a token's risk, in words. A card used to carry the whole audit as codes
 * (M F Dev 1.3% T10 51% 496× dev) that only someone who already knew them could read; the ring gives the score
 * and this gives its main cause. The full list stays one hover or tap away.
 */
export interface ReasonInput {
  risk: number;
  flags?: { level: string; text: string }[];
  intel?: { insidersPct: number | null } | null;
}
export interface Reason { tone: "bad" | "warn" | "good"; text: string; all: string }

const short = (text: string) => text.split(" — ")[0];

export function riskReason(t: ReasonInput): Reason {
  const flags = t.flags || [];
  const all = flags.map((f) => f.text).join("\n");
  const bad = flags.find((f) => f.level === "bad"), warn = flags.find((f) => f.level === "warn");
  const insiders = t.intel?.insidersPct;
  // our own launch-wallet analysis outranks the generic flags when it found a real concentration
  if (insiders != null && insiders >= 20) return { tone: "bad", text: "Launch insiders hold " + Math.round(insiders) + "%", all };
  if (bad) return { tone: "bad", text: short(bad.text), all };
  if (warn) return { tone: "warn", text: short(warn.text), all };
  return { tone: "good", text: flags.length ? "Nothing alarming" : "Not audited yet", all };
}
