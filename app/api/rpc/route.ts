import { readTextBody } from "@/lib/server/request-body";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { rpcRaw } from "@/lib/server/rpc";
export const dynamic = "force-dynamic";

const ALLOW = new Set([
  "getAccountInfo", "getMultipleAccounts", "getLatestBlockhash", "getSignatureStatuses", "getBalance",
  "getTokenAccountsByOwner", "getMinimumBalanceForRentExemption", "simulateTransaction", "getSlot",
  "getFeeForMessage",
]);

function err(status: number, message: string, id: unknown = null) {
  return Response.json({ jsonrpc: "2.0", id, error: { code: -32000 - status, message } }, { status });
}

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const input = await readTextBody(req, 80_000);
  if (!input.ok) return err(input.status, input.status === 413 ? "request too large" : "bad request");
  const text = input.value;
  let body: any;
  try { body = JSON.parse(text); } catch { return err(400, "bad json"); }
  const calls = Array.isArray(body) ? body : [body];
  if (!calls.length || calls.length > 20) return err(400, "batch size 1..20");
  for (const c of calls) if (!c || typeof c.method !== "string" || !ALLOW.has(c.method)) return err(403, "method not allowed", c?.id ?? null);
  if (!allow("rpc:" + clientIp(req), calls.length)) return err(429, "rate limited", calls[0]?.id ?? null);
  try {
    // transactions go through /api/send (rebroadcast + status); this proxy only reads
    const r = await rpcRaw(text);
    return new Response(r.text, { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return err(502, "network unavailable", calls[0]?.id ?? null);
  }
}
