import { holdings } from "@/features/spot/server/holdings";
import { allow, clientIp } from "@/lib/server/ratelimit";
// One confirmed wallet snapshot serves all the blocks opened by an account.
const pending = new Map<string, ReturnType<typeof holdings>>();
const recent = new Map<string, { at: number; data: Awaited<ReturnType<typeof holdings>> }>();
const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function read(owner: string, refresh: boolean) {
  const last = recent.get(owner);
  if (!refresh && last && Date.now() - last.at < 3000) return last.data;
  const existing = pending.get(owner);
  if (existing) return existing;
  const request = holdings(owner).then(data => {
    recent.delete(owner);
    if (recent.size >= 1000) recent.delete(recent.keys().next().value!);
    recent.set(owner, { at: Date.now(), data });
    return data;
  }).finally(() => pending.delete(owner));
  pending.set(owner, request);
  return request;
}
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const url = new URL(req.url);
  const owner = url.searchParams.get("owner") || "";
  if (!KEY.test(owner)) return Response.json({ error: "bad owner" }, { status: 400 });
  const refresh = Number(url.searchParams.get("refresh")) > 0;
  if (!refresh) {
    const cached = recent.get(owner);
    if (cached && Date.now() - cached.at < 3000) {
      return Response.json({ ...cached.data, owner }, { headers: { "cache-control": "no-store" } });
    }
    const inflight = pending.get(owner);
    if (inflight) {
      try {
        return Response.json({ ...(await inflight), owner }, { headers: { "cache-control": "no-store" } });
      } catch { /* fall through to rate-limited fresh read */ }
    }
  }
  if (!allow("holdings:" + clientIp(req), 4, 16, 32)) return Response.json({ error: "rate limited" }, { status: 429 });
  try { return Response.json({ ...await read(owner, refresh), owner }, { headers: { "cache-control": "no-store" } }); }
  catch { return Response.json({ error: "The token index is temporarily unavailable." }, { status: 503, headers: { "cache-control": "no-store", "retry-after": "3" } }); }
}
