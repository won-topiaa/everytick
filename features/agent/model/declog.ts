/**
 * The decision log: what an agent proposed, from what it read, and what became of it. One chain per wallet,
 * append-only; each entry carries the hash of the one before it, so an entry cannot be changed, dropped or put in
 * later without every hash after it changing. A record of performance is only worth something if it could not
 * have been tidied afterwards; this is what makes it so.
 *
 *   proposal  the agent drafted an order: which agent (see agentVersion), a hash of what the trader asked, each
 *             tool it read with a hash of what the tool answered, the order as drafted, a hash of what it said
 *   outcome   what the trader did with a proposal (signed, with the transaction's signature; or dismissed)
 *
 * What the trader typed and what the agent said are kept as hashes only: the log proves what was decided without
 * holding the conversation. The order itself is kept whole, since it is what the record is about.
 *
 * entry hash = sha256(prev hash, newline, seq, newline, canonical JSON of the body). Canonical: keys sorted, no
 * spaces; so the same body always hashes the same wherever it is checked. Pure (node's own sha256).
 */
import { createHash } from "node:crypto";

export const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonical(o[k])).join(",") + "}";
}

export interface Read { tool: string; args: string; result: string }
export interface ProposalBody { kind: "proposal"; at: number; agent: string; ask: string; read: Read[]; plan: Record<string, unknown>; said: string }
export interface OutcomeBody { kind: "outcome"; at: number; of: string; result: "signed" | "dismissed"; sig?: string }
export type DecisionBody = ProposalBody | OutcomeBody;
export interface Entry { seq: number; prev: string; hash: string; body: DecisionBody }
export const GENESIS = "0".repeat(64);

export const entryHash = (prev: string, seq: number, body: DecisionBody) => sha(prev + "\n" + seq + "\n" + canonical(body));
export function append(last: Pick<Entry, "seq" | "hash"> | null, body: DecisionBody): Entry {
  const seq = (last?.seq ?? 0) + 1, prev = last?.hash ?? GENESIS;
  return { seq, prev, hash: entryHash(prev, seq, body), body };
}
/** a chain read back, oldest first: whole, or the first place it does not hold */
export function verify(entries: Entry[]): { ok: boolean; brokenAt: number | null } {
  let prev = GENESIS, seq = 0;
  for (const e of entries) {
    seq += 1;
    if (e.seq !== seq || e.prev !== prev || e.hash !== entryHash(prev, seq, e.body)) return { ok: false, brokenAt: e.seq };
    prev = e.hash;
  }
  return { ok: true, brokenAt: null };
}
/** what a tool call adds to a proposal's "read": the call as made, and a hash of the answer */
export const readOf = (tool: string, args: unknown, result: string): Read => ({ tool, args: canonical(args), result: sha(result) });
/** which agent decided: its model, its instructions and its tools, as one short id; any of them changing is a new agent */
export const agentVersion = (model: string, instructions: string, tools: string[]) => sha(canonical({ model, instructions: sha(instructions), tools: [...tools].sort() })).slice(0, 16);

/** a wallet's log in figures: proposals made, how many were signed, dismissed or left */
export function tally(entries: Entry[]): { proposals: number; signed: number; dismissed: number; open: number } {
  const done = new Map<string, "signed" | "dismissed">();
  let proposals = 0;
  for (const e of entries) { if (e.body.kind === "proposal") proposals += 1; else if (!done.has(e.body.of)) done.set(e.body.of, e.body.result); }
  const signed = [...done.values()].filter((r) => r === "signed").length, dismissed = done.size - signed;
  return { proposals, signed, dismissed, open: Math.max(0, proposals - done.size) };
}
