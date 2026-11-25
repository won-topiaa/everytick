import { symbolNews } from "@/features/asset/server/symbolnews";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const symbol = (q.get("symbol") || "").trim().slice(0, 60);
  // ?kind=token&ticker=XYZ: the word is a token's name, not a company's (features/asset/model/newsfilter.ts)
  const ticker = (q.get("ticker") || "").trim().slice(0, 16);
  return Response.json(await symbolNews(symbol, { token: q.get("kind") === "token", ticker: /^[A-Za-z0-9$._-]*$/.test(ticker) ? ticker : "" }), { headers: { "cache-control": "no-store" } });
}
