import { intelReport } from "@/features/scout/server/intel";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/** Launch wallets, deployer flow, linked clusters and the dev-coin / real-tech read for one token. Poll while `status` is queued or working. */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  const ip = clientIp(req);
  if (!allow("intel:" + ip, 1, 2, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const { mint } = await ctx.params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return Response.json({ error: "bad mint" }, { status: 400 });
  // reading a finished report is cheap; starting an analysis is a few hundred chain reads: 8 new ones a minute per visitor
  const r = await intelReport(mint, () => allow("intel-new:" + ip, 1, 8 / 60, 8)).catch(() => null);
  if (!r) return Response.json({ error: "unavailable" }, { status: 503 });
  return Response.json(r, { headers: { "cache-control": "no-store" } });
}
