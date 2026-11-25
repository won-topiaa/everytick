import { sender } from "@/features/perps/server/sender";
import { rpc } from "@/lib/server/rpc";
import { json } from "@/features/perps/server/util";
import { publicRec, type Until } from "@/features/perps/model/sendstate";
export const dynamic = "force-dynamic";
/**
 * Status of a transaction sent through /api/send. If this server did not take the send (the other origin did,
 * or this process restarted), the answer comes straight from the chain, so a client never loses track of an
 * order because a server changed underneath it.
 *
 * `&wait=<ms>&until=landed|confirmed`: the answer is held (10 s at most) until the transaction has reached that
 * point or anything else about it changes, so the page hears of it at once instead of on its next poll.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const sig = q.get("sig") || "";
  const hub = sender();
  const wait = Math.min(10_000, Math.max(0, Number(q.get("wait")) || 0));
  const until: Until = q.get("until") === "landed" ? "landed" : "confirmed";
  const r = wait && hub.recs.has(sig) ? await hub.wait(sig, wait, until) : hub.recs.get(sig);
  if (r) return json(publicRec(r));
  if (!/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(sig)) return json({ sig, status: "unknown" }, 404);
  try {
    const st = await rpc<{ value: ({ confirmationStatus?: string; err?: unknown; slot?: number } | null)[] }>("getSignatureStatuses", [[sig], { searchTransactionHistory: true }], 3000);
    const v = st?.value?.[0];
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) return json({ sig, status: v.err ? "failed" : "confirmed", slot: v.slot, err: v.err ?? undefined, reason: v.err ? "The transaction failed on chain." : undefined });
    return json({ sig, status: "pending" });
  } catch { return json({ sig, status: "pending" }); }
}
