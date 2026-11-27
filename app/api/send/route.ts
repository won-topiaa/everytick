import { readObjectBody } from "@/lib/server/request-body";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { sender } from "@/features/perps/server/sender";
import { publicRec, type Until } from "@/features/perps/model/sendstate";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { json } from "@/features/perps/server/util";
export const dynamic = "force-dynamic";
/**
 * POST {tx: base64 signed transaction, wait?: ms, until?: "landed" | "confirmed"} -> {signature, status, landed, …}.
 * The server rebroadcasts until confirmed or 20 s. With `wait` the answer is held (3 s at most) until the
 * transaction has reached `until`, so a page learns that its order landed in this one round trip instead of by
 * asking afterwards. Without it the answer is at once, as before.
 */
export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  if (!allow("send:" + clientIp(req), 1, 20, 60)) return Response.json({ error: "The send queue is busy. This request was declined before broadcast." }, { status: 429, headers: { "retry-after": "1", "x-everytick-admission": "rejected", "cache-control": "no-store" } });
  const input = await readObjectBody<{ tx?: unknown; wait?: unknown; until?: unknown }>(req, 8192);
  if (!input.ok) return json({ error: input.status === 413 ? "request too large" : "bad json" }, input.status);
  const b = input.value;
  if (typeof b?.tx !== "string") return json({ error: "tx (base64) required" }, 400);
  try {
    const hub = sender();
    const r = hub.submit(b.tx);
    const accepted = b.until === "accepted";
    const wait = accepted ? 0 : Math.min(3000, Math.max(0, Number(b.wait) || 0));
    const until: Until = b.until === "landed" ? "landed" : "confirmed";
    return json(publicRec(wait ? (await hub.wait(r.sig, wait, until)) || r : r));
  } catch (e: any) { return json({ error: String(e?.message ?? e) }, 400); }
}
