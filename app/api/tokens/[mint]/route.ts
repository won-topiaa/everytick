import { tokenLookup } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("token:" + clientIp(req), 2, 6, 40)) return Response.json({ error: "rate limited" }, { status: 429 });
  const { mint } = await ctx.params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return Response.json({ error: "bad mint" }, { status: 400 });
  const r = await tokenLookup(mint).catch(() => ({ token: null, busy: true }));
  // "we could not ask" is not "there is no such token": the page waits and asks again on 503, and only says unknown on 404
  if (!r.token) return r.busy ? Response.json({ error: "busy" }, { status: 503, headers: { "retry-after": "3", "cache-control": "no-store" } }) : Response.json({ error: "not found" }, { status: 404, headers: { "cache-control": "no-store" } });
  return Response.json(r.token, { headers: { "cache-control": "no-store" } });
}
