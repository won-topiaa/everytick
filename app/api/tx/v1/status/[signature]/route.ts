import { sender } from "@/features/perps/server/sender";
import { publicRec } from "@/features/perps/model/sendstate";
import { rpc } from "@/lib/server/rpc";
import { caller, fail, ok } from "@/features/botapi/server/gate";
export const dynamic = "force-dynamic";
/** GET → where a transaction is: our send record when it went through us, else the chain's own status. */
export async function GET(req: Request, ctx: { params: Promise<{ signature: string }> }) {
  const c = caller(req, "read");
  if (c instanceof Response) return c;
  const sig = (await ctx.params).signature;
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) return fail("bad_request", "Give a transaction signature in base58.", 400);
  const mine = sender().recs.get(sig);
  if (mine) return ok(publicRec(mine));
  try {
    const r = await rpc<{ value: ({ confirmationStatus?: string; err?: unknown; slot?: number } | null)[] }>("getSignatureStatuses", [[sig], { searchTransactionHistory: true }], 5000);
    const v = r.value?.[0];
    if (!v) return fail("not_found", "No transaction with this signature was seen.", 404);
    const status = v.err ? "failed" : v.confirmationStatus === "processed" ? "pending" : "confirmed";
    return ok({ signature: sig, status, landed: true, slot: v.slot, err: v.err ?? null });
  } catch { return fail("upstream", "The chain did not answer. Try again in a moment.", 502); }
}
