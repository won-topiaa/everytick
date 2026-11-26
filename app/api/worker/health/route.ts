import { ROLE } from "@/lib/server/role";
import { loopLag } from "@/lib/server/looplag";
import { geyserStatus } from "@/features/spot/server/geyser";
import { tapeStatus, historyStatus } from "@/features/spot/server/tokentape";
import { jupStats } from "@/features/spot/server/jupbudget";
import { jupChartStatus } from "@/features/charts/server/jupcharts";
import { registryStats } from "@/features/spot/server/tokens";
import { storeState } from "@/features/wallet/server/store";
import { historyLaneStats } from "@/lib/server/rpc";
import { egressStats } from "@/lib/server/egress";
export const dynamic = "force-dynamic";
export function GET() {
  const mem = process.memoryUsage();
  return Response.json({ ok: true, role: ROLE, up: Math.round(process.uptime()), lag: loopLag(), rssMb: Math.round(mem.rss / 1048576), registry: registryStats(), walletRecord: storeState(), historyLanes: historyLaneStats(), geyser: geyserStatus(), tape: tapeStatus(), history: historyStatus(), jupCharts: jupChartStatus(), jupiter: jupStats(), egress: egressStats() }, { headers: { "cache-control": "no-store" } });
}
