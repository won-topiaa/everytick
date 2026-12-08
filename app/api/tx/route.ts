import { readTextBody } from "@/lib/server/request-body";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const ip = clientIp(req);
  const busy = () => Response.json({ ok: false, message: "The order queue is busy. This request did not reach the venue." }, { status: 429, headers: { "retry-after": "1", "x-everytick-admission": "rejected", "cache-control": "no-store" } });
  if (!allow("relay-input:" + ip, 1, 20, 64)) return busy();
  const port = process.env.RELAY_PORT || "8791";
  try {
    const input = await readTextBody(req, 64 * 1024);
    if (!input.ok) return Response.json({ ok: false, message: input.status === 413 ? "Request too large." : "Bad request." }, { status: input.status });
    let body;
    try { body = JSON.parse(input.value); } catch { return Response.json({ ok: false, message: "Bad request." }, { status: 400 }); }
    const preview = body?.kind === "preview";
    if (!allow((preview ? "estimate:" : "tx:") + ip, 1, preview ? 10 : 10, preview ? 30 : 32)) return busy();
    const r = await fetch("http://127.0.0.1:" + port + "/tx", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: input.value,
      signal: AbortSignal.timeout(20000),
    });
    const text = await r.text();
    const headers: Record<string, string> = { "content-type": "application/json", "cache-control": "no-store" };
    const rms = r.headers.get("x-relay-ms");
    if (rms) headers["x-relay-ms"] = rms;
    return new Response(text, { status: r.status, headers });
  } catch {
    return Response.json({ ok: false, code: "relay", message: "The order service is restarting. Try again in a few seconds." }, { status: 503 });
  }
}
