import { alphaRefuse } from "@/features/points/server/alphapass";
import { autoFuelStatus, buildAutoFuel } from "@/features/spot/server/autofuel";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";

export const dynamic = "force-dynamic";
const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function GET(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const wallet = new URL(req.url).searchParams.get("wallet") || "";
  if (!KEY.test(wallet)) return Response.json({ error: "wallet required" }, { status: 400 });
  if (!allow("autofuel-get:" + clientIp(req), 1, 12, 30)) {
    return Response.json({ error: "rate limited" }, { status: 429 });
  }
  try {
    return Response.json(await autoFuelStatus(wallet), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: String((e as Error).message || "Auto-fuel status unavailable.") }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const ip = clientIp(req);
  if (!allow("autofuel-post:" + ip, 1, 4, 12)) {
    return Response.json({ ok: false, message: "Too many auto-fuel requests. Wait a moment." }, { status: 429 });
  }
  const input = await readObjectBody<{ wallet?: string; usdcAmount?: number }>(req, 4096);
  if (!input.ok) return Response.json({ ok: false, message: "Invalid auto-fuel request." }, { status: input.status });
  const wallet = String(input.value.wallet || "");
  if (!KEY.test(wallet)) return Response.json({ ok: false, message: "Connect a wallet first." }, { status: 400 });
  try {
    const out = await buildAutoFuel(wallet, input.value.usdcAmount);
    return Response.json(out, { status: out.ok ? 200 : 400, headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ ok: false, message: String((e as Error).message || "Could not prepare auto-fuel swap.") }, { status: 502 });
  }
}
