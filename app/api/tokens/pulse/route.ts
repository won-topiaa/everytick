import { riskPass } from "@/features/workspace/tokencols";
import { pulse } from "@/features/spot/server/tokens";
import { cachedJson } from "@/lib/server/memo";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { intelBrief, intelPrewarm } from "@/features/scout/server/intel";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!allow("tokens:" + clientIp(req), 2, 6, 30)) return Response.json({ error: "rate limited" }, { status: 429 });
  const query = new URL(req.url).searchParams;
  const pad = query.get("pad");
  const risk = riskPass(query.get("risk"));
  const rawLim = Number(query.get("limit") || 40);
  const limit = Number.isFinite(rawLim) ? Math.max(10, Math.min(120, Math.round(rawLim))) : 40;
  if (pad && pad.length > 128) return Response.json({ error: "Invalid launchpad" }, { status: 400 });
  const v = pulse(pad, risk, limit);
  if (v.filter && v.filter !== "other" && !Object.hasOwn(v.counts.byLaunchpad, v.filter)) return Response.json(v);
  return cachedJson("pulse:" + JSON.stringify([v.filter, risk, limit]), 400, () => {
    // tokens close to graduating and freshly graduated are where the decision gets made: analyse those ahead of the click
    intelPrewarm([...v.stretch.slice(0, 12), ...v.migrated.slice(0, 12)].map((t) => t.mint));
    const mark = <T extends { mint: string }>(rows: T[]) => rows.map((t) => { const b = intelBrief(t.mint); return b ? { ...t, intel: b } : t; });
    return { ...v, fresh: mark(v.fresh), stretch: mark(v.stretch), migrated: mark(v.migrated) };
  });
}
