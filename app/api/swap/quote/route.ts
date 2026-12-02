import { validVenueLabel } from "@/features/spot/model/routeview";
import { quote } from "@/features/spot/server/swap";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { sealQuote } from "@/features/spot/model/seal";
import { sealSecret } from "@/lib/server/apisecret";
export const dynamic = "force-dynamic";
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export async function GET(req: Request) {
  if (!allow("swapq:" + clientIp(req), 1, 30, 120)) return Response.json({ error: "rate limited" }, { status: 429 });
  const p = new URL(req.url).searchParams;
  const inputMint = p.get("in") || p.get("inputMint") || "", outputMint = p.get("out") || p.get("outputMint") || "", amount = p.get("amount") || "";
  const venue = p.get("venue");
  if (venue !== null && !validVenueLabel(venue)) return Response.json({ error: "Invalid venue" }, { status: 400 });
  const raw = p.get("slippageBps") || "auto";
  const slippage: number | "auto" = raw === "auto" || raw === "0" ? "auto" : Math.max(5, Math.min(5000, Number(raw) || 50));
  if (!MINT.test(inputMint) || !MINT.test(outputMint) || !/^\d{1,20}$/.test(amount)) return Response.json({ error: "bad params" }, { status: 400 });
  try { return Response.json(sealQuote(await quote(inputMint, outputMint, amount, slippage, p.get("deposit") === "phoenix" ? 24 : undefined, { venue: venue ?? undefined, ticket: p.get("ticket") === "1" }), sealSecret(), Date.now()), { headers: { "cache-control": "no-store" } }); }
  catch (e) { return Response.json({ error: String((e as Error).message) }, { status: 502 }); }
}
