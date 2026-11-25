import { holdings } from "@/features/spot/server/holdings";
import { allow, clientIp } from "@/lib/server/ratelimit";
// One confirmed wallet snapshot serves all the blocks opened by an account.
const pending = new Map<string, ReturnType<typeof holdings>>();
const recent = new Map<string, { at: number; data: Awaited<ReturnType<typeof holdings>> }>();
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
  if (!allow("holdings:" + clientIp(req), 2, 2, 8)) return Response.json({ error: "rate limited" }, { status: 429 });
  const owner = new URL(req.url).searchParams.get("owner") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) return Response.json({ error: "bad owner" }, { status: 400 });
  try { return Response.json({ ...await read(owner, Number(new URL(req.url).searchParams.get("refresh")) > 0), owner }, { headers: { "cache-control": "no-store" } }); }
  catch { return Response.json({ error: "The token index is temporarily unavailable." }, { status: 503, headers: { "cache-control": "no-store", "retry-after": "3" } }); }
}
