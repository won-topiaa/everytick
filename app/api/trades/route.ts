import { json, findMarket } from "@/features/perps/server/util";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const s = findMarket(new URL(req.url).searchParams.get("market")); if (!s) return json({ error: "unknown market" }, 404);
  return json(s.trades.slice(0, 200));
}
