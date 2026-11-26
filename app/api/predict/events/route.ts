import { getPredictEvents } from "@/features/predict/server/events";
import type { Provider } from "@/features/predict/model/predict";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const rawProvider = q.get("provider");
  const provider: Provider = rawProvider === "kalshi" ? "kalshi" : "polymarket";
  const category = (q.get("category") || "trending").toLowerCase().replace(/[^a-z0-9-]/g, "") || "trending";
  try {
    const res = await getPredictEvents(provider, category);
    return Response.json(res, { headers: { "cache-control": "public, max-age=10, s-maxage=20" } });
  } catch {
    return Response.json({ error: "Prediction markets are temporarily unavailable.", events: [] }, { status: 503 });
  }
}
