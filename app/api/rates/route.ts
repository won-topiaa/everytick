/**
 * The interest rates a chart can be compared with (features/charts/model/rates.ts), each with its latest figure:
 * the live market's oracle price for the Treasury yields when it can be read, else FRED's last daily figure.
 */
import { RATES } from "@/features/charts/model/rates";
import { rateList } from "@/features/charts/server/rates";
import { liveOracle } from "@/features/charts/server/ratelive";

export const dynamic = "force-dynamic";

export async function GET() {
  const fred = new Map((await rateList()).map((r) => [r.id, r]));
  const rates = await Promise.all(RATES.map(async (r) => {
    const f = fred.get(r.id);
    const now = r.live ? (await liveOracle(r.live)).at(-1) : undefined;
    return now && Date.now() / 1000 - now.time < 600
      ? { ...r, last: now.value, date: new Date(now.time * 1000).toISOString(), source: "live" }
      : { ...r, last: f?.last ?? null, date: f?.date ?? null, source: "fred" };
  }));
  return Response.json({ rates }, { headers: { "cache-control": "public, max-age=30" } });
}
