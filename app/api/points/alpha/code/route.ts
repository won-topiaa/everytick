import { alphaCookie, alphaRedeem } from "@/features/points/server/alpha";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** A code typed on /alpha: the browser becomes the tester the code belongs to. Ten tries a network per ten minutes. */
export async function POST(req: Request) {
  const no = (error: string, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
  if (!allow("alphacode:" + clientIp(req), 1, 1 / 60, 10)) return no("Too many tries from this network. Wait a few minutes and try again.", 429);
  let body: { code?: unknown };
  try { body = await req.json(); } catch { return no("Enter the code from your invite.", 400); }
  let got: ReturnType<typeof alphaRedeem> = null;
  try { got = alphaRedeem(body.code); } catch { return no("The list is busy. Try again in a moment.", 503); }
  if (!got) return no("That code is not one of ours. Check it against your invite mail.", 404);
  return Response.json({ ok: true, seat: got.status.seat }, { headers: { "set-cookie": alphaCookie(got.token, true), "cache-control": "no-store" } });
}
