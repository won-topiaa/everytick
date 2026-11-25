import { alphaRefuse } from "@/features/points/server/alphapass";
import { sessionFrom } from "@/features/points/server/http";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/** The maker service listens on loopback only; this route adds the signed-in wallet as the owner. */
function maker() {
  return (process.env.MAKER_URL || "http://127.0.0.1:" + (process.env.MAKER_PORT || "8793")).replace(/\/$/, "");
}

async function call(path: string, init: RequestInit) {
  try {
    const headers = new Headers(init?.headers);
    headers.set("x-maker-secret", process.env.MAKER_SECRET || "");
    const r = await fetch(maker() + path, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(8000) });
    return Response.json(await r.json(), { status: r.status, headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "Maker is not available right now." }, { status: 503 });
  }
}

export async function GET(req: Request) {
  const owner = sessionFrom(req);
  if (!owner) return Response.json({ signedIn: false }, { status: 401 });
  if (!allow("maker:" + clientIp(req), 1, 2, 10)) return Response.json({ error: "slow down" }, { status: 429 });
  return call("/status?owner=" + encodeURIComponent(owner), { method: "GET" });
}

const ACTIONS = new Set(["prepare", "activate", "params", "pause", "stop"]);

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const owner = sessionFrom(req);
  if (!owner) return Response.json({ signedIn: false }, { status: 401 });
  if (!allow("maker:" + clientIp(req), 1, 1, 6)) return Response.json({ error: "slow down" }, { status: 429 });
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  if (!ACTIONS.has(action)) return Response.json({ error: "unknown action" }, { status: 400 });
  return call("/" + action, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner, market: body.market, mode: body.mode, params: body.params }) });
}
