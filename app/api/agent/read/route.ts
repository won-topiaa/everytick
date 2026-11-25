import { marketRead } from "@/features/scout/server/read";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/** Scout's read of one market (GET /api/agent/read?symbol=SOL&lang=en). The facts it was written from come with it. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const symbol = (url.searchParams.get("symbol") || "").trim().toUpperCase();
  const lang = url.searchParams.get("lang") === "ko" ? "ko" : "en";
  if (!/^[A-Z0-9]{1,15}$/.test(symbol)) return Response.json({ error: "symbol" }, { status: 400 });
  // a read is kept two minutes a market, so a visitor needs few; this keeps one address from driving the model
  if (!allow("read:" + clientIp(req), 1, 0.5, 12)) return Response.json({ error: "rate limited" }, { status: 429, headers: { "cache-control": "no-store" } });
  try {
    const read = await marketRead(symbol, lang);
    return Response.json(read, { status: read.note === "not-listed" ? 404 : 200, headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "busy" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
