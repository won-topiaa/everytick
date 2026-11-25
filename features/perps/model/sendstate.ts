/**
 * What is known of a transaction we sent, and what a new reading from the chain changes.
 *
 * A transaction is first seen in a block the node has processed, and about one to two slots later that block is
 * confirmed by the cluster. The relay used to look every 400 ms and count only "confirmed", and the page slept
 * 400 ms before its first question and asked again at growing intervals: a trade that had landed took another one
 * to two seconds to say so. Now the first sighting is recorded as `landed`, with the result of running it (a
 * transaction that failed has failed in that block), and whoever is waiting is told at once.
 *
 * Landed is not final: a processed block can be dropped, rarely. So:
 *   - success is reported at landing only to callers that ask for it (an order ticket); the relay keeps
 *     rebroadcasting until the cluster confirms, as before;
 *   - failure is only declared at confirmation, as before — a failed run in a block that is later dropped is not a
 *     failed order.
 */
export interface SendRec {
  sig: string; receivedAt: number; status: "pending" | "confirmed" | "failed" | "expired";
  err?: unknown; slot?: number; sends: number; sendError?: string; reason?: string;
  /** first seen in a processed block, and how long after we received it */
  landedAt?: number; landedMs?: number;
  confirmedAt?: number; latencyMs?: number;
}
export interface ChainStatus { confirmationStatus?: string; err?: unknown; slot?: number }
export type Until = "landed" | "confirmed";

/** Applies one `getSignatureStatuses` value to the record. Returns what it changed, if anything. */
export function applyStatus(rec: SendRec, v: ChainStatus | null | undefined, now: number): "landed" | "confirmed" | "failed" | null {
  if (!v || rec.status !== "pending") return null;
  let step: "landed" | "confirmed" | "failed" | null = null;
  if (rec.landedAt == null) { rec.landedAt = now; rec.landedMs = now - rec.receivedAt; step = "landed"; }
  rec.slot = v.slot; rec.err = v.err ?? undefined;
  if (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized") {
    rec.status = v.err ? "failed" : "confirmed";
    rec.confirmedAt = now; rec.latencyMs = now - rec.receivedAt;
    step = v.err ? "failed" : "confirmed";
  }
  return step;
}

/** Has the record reached what the caller is waiting for? Anything that is no longer pending has. */
export function reached(rec: SendRec, until: Until): boolean {
  return rec.status !== "pending" || (until === "landed" && rec.landedAt != null && rec.err == null);
}

/** For the page: is this answer a success for a caller waiting `until`? */
export function succeeded(st: { status?: string; landed?: boolean; err?: unknown } | null | undefined, until: Until): boolean {
  return !!st && (st.status === "confirmed" || (until === "landed" && st.status === "pending" && !!st.landed && st.err == null));
}

/** What the routes answer with. */
export function publicRec(rec: SendRec) {
  return { sig: rec.sig, signature: rec.sig, receivedAt: rec.receivedAt, status: rec.status, landed: rec.landedAt != null, landedMs: rec.landedMs, latencyMs: rec.latencyMs, slot: rec.slot, err: rec.err, reason: rec.reason, sends: rec.sends, sendError: rec.sendError };
}
