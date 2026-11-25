import { equityCareHealth } from "@/features/stocks/server/equityCare";
import { peekLive } from "@/features/perps/server/live";
export const dynamic = "force-dynamic";

/**
 * Are the charts drawn right, by the hub's own audit (features/perps/server/live.ts auditCharts, rules in features/charts/model/charthealth.ts):
 * the faults open now, how long each has lasted and how often it was mended, how many were healed, how far the
 * sweep over every market has got, and what the reference feed has been answering. `ok: false` means a fault has
 * outlived its repairs for three minutes, or the audit itself has stopped: the watchdog alerts on it. Nothing here
 * is private; nothing is read to answer it.
 */
export async function GET() {
  const hub = peekLive();
  const body = hub ? hub.chartHealth() : { ok: true, idle: true, summary: "" };
  const equityArchive = equityCareHealth();
  const equityFault = equityArchive.status !== "running" && process.uptime()>180;
  return Response.json({ ...body, ok: body.ok && !equityFault,
    summary: [body.summary,equityFault ? "Equity archive recovery: "+equityArchive.status : ""].filter(Boolean).join(". "), equityArchive }, { headers: { "cache-control": "no-store" } });
}
