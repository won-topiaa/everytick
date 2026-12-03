import { allHolders } from "@/features/asset/server/allholders";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/** Every holder of a token, a page at a time: ?offset=0&limit=100&q=<address start or label> */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("tholdersall:" + clientIp(req), 1, 3, 12)) return Response.json({ error: "rate limited" }, { status: 429 });
  const { mint } = await ctx.params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return Response.json({ error: "Not a token address." }, { status: 400 });
  const u = new URL(req.url);
  const n = (k: string, d: number) => { const v = Number(u.searchParams.get(k)); return Number.isFinite(v) && v >= 0 ? v : d; };
  try {
    const page = await allHolders(mint, n("offset", 0), Math.min(500, n("limit", 100)), (u.searchParams.get("q") || "").trim().slice(0, 64));
    return Response.json(page, { headers: { "cache-control": "public, max-age=30" } });
  } catch {
    return Response.json({ error: "Holder list temporarily unavailable." }, { status: 502 });
  }
}
