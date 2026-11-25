import { tokenLookup } from "@/features/spot/server/tokens";
import { complete, modelConfig } from "@/features/scout/server/llm";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { intelPeek } from "@/features/scout/server/intel";
import { tokenBrief } from "@/features/scout/server/tokenbrief";
import { systemFor } from "@/features/scout/model/harness";
import { tokenRead } from "@/features/scout/model/tokenRead";
import { tidy } from "@/features/scout/model/read";
export const dynamic = "force-dynamic";

interface Read { text: string; by: "model" | "rules"; model: string | null; at: number }
type Result = { read: Read } | { error: string; status: number };
const cache = new Map<string, Read>();
const pending = new Map<string, Promise<Result>>();
const headers = { "cache-control": "no-store" };
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  const { mint } = await ctx.params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return Response.json({ error: "bad mint" }, { status: 400, headers });
  const ko = /^ko/i.test(new URL(req.url).searchParams.get("lang") || "");
  const intel = intelPeek(mint);
  const key = [mint, ko, intel?.at || 0].join(":");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.by === "model" ? 120_000 : 30_000)) return Response.json({ ...hit, cached: true }, { headers });
  let job = pending.get(key);
  if (!job) {
    if (!allow("take:" + clientIp(req), 3, 2, 10)) return Response.json({ error: "rate limited" }, { status: 429, headers: { ...headers, "retry-after": "2" } });
    job = (async (): Promise<Result> => {
      const { token, busy } = await tokenLookup(mint);
      if (!token) return { error: busy ? "busy" : "not found", status: busy ? 503 : 404 };
      const measured = tokenRead(token, intel?.intel || null, ko);
      if (!measured && !intel?.verdict) return { error: "insufficient data", status: 422 };
      const cfg = modelConfig();
      const written = cfg ? tidy(await complete(systemFor("token"), `Language: ${ko ? "Korean" : "English"}\nToken: ${tokenBrief(token, intel)}`, 450, 6500)) : "";
      const text = written || measured;
      if (!text) return { error: "insufficient data", status: 422 };
      const read: Read = { text, by: written ? "model" : "rules", model: written && cfg ? cfg.model : null, at: Date.now() };
      cache.set(key, read);
      if (cache.size > 2000) for (const k of [...cache.keys()].slice(0, 500)) cache.delete(k);
      return { read };
    })().catch((): Result => ({ error: "busy", status: 503 })).finally(() => pending.delete(key));
    pending.set(key, job);
  }
  const result = await job;
  return "read" in result ? Response.json(result.read, { headers }) : Response.json({ error: result.error }, { status: result.status, headers });
}
