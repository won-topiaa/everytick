import { pulse, trendingTokens } from "@/features/spot/server/tokens";
import { intelBrief, intelPrewarm } from "@/features/scout/server/intel";
import { cachedJson } from "@/lib/server/memo";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { isMeme, pickTokens } from "@/features/predict/model/easy";
export const dynamic = "force-dynamic";
/**
 * Easy mode's tokens (features/predict/model/easy.ts pickTokens): graduated memecoins Scout clears. Candidates are
 * the launch board's graduated column and the hour's trending and most-traded lists; each carries Scout's reading
 * when it has one, and the graduated memecoins it has not read yet are queued for it (served from the worker, where
 * Scout runs: nginx sends /api/tokens/ there).
 */
export async function GET(req: Request) {
  if (!allow("easy:" + clientIp(req), 1, 4, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  return cachedJson("predict-easy", 5000, () => {
    const p = pulse(), t = trendingTokens();
    const rows = [...t.trending, ...t.traded, ...p.migrated].filter((r) => r.graduatedPool && isMeme(r));
    const withIntel = rows.map((r) => ({ ...r, intel: intelBrief(r.mint) }));
    intelPrewarm(withIntel.filter((r) => !r.intel).map((r) => r.mint).slice(0, 20));
    return { time: Date.now(), tokens: pickTokens(withIntel), considered: withIntel.length, read: withIntel.filter((r) => r.intel).length };
  });
}
