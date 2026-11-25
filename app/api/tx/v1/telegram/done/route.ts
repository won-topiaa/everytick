import { intent, recordSignature } from "@/features/telegram/server/db";
import { orderReceipt } from "@/features/telegram/model/receipt";
import { body, fail, ok } from "@/features/botapi/server/gate";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!allow("tg-receipt:" + clientIp(req), 1, 2, 12)) return fail("rate_limited", "Try again shortly.", 429);
  const b = await body<{ id?: unknown; tx?: unknown }>(req, 4096);
  if (!b || typeof b.id !== "string" || typeof b.tx !== "string") return fail("bad_request", "Reopen the signing page to record this order.", 400);
  const order = intent(b.id);
  if (!order) return fail("not_found", "This order is not here.", 404);
  const receipt = orderReceipt(b.tx, order.wallet, true);
  if (!receipt?.signature || !recordSignature(order.id, receipt.digest, receipt.signature)) {
    return fail("rejected", "The signed order does not match an available request.", 409);
  }
  return ok({ signature: receipt.signature, status: "recorded" });
}
