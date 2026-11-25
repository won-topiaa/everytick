import { jupLiq } from "@/features/perps/server/jupliq";
export const dynamic = "force-dynamic";
/**
 * Jupiter Perps' open positions with their liquidation prices, as the worker process found and followed them
 * (features/perps/server/jupliq.ts). Asked for by the web process over the loopback once a minute; the scan that
 * finds them is bulk work and does not run there.
 */
export async function GET(req: Request) {
  // the loopback only: through nginx the forwarded address is the visitor's; from the web process it is this machine's
  const from = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().replace(/^::ffff:/, "");
  if (from && from !== "127.0.0.1" && from !== "::1") return Response.json({ error: "Not found." }, { status: 404 });
  const j = jupLiq();
  return Response.json({ open: j.open, status: j.status() }, { headers: { "cache-control": "no-store" } });
}
