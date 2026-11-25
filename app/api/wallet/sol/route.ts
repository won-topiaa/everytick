import { rpc } from "@/lib/server/rpc";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** SOL balance at processed commitment: cheap enough to poll while someone waits for a deposit. */
export async function GET(req: Request) {
  if (!allow("sol:" + clientIp(req), 1, 2, 10)) return Response.json({ error: "rate limited" }, { status: 429 });
  const owner = new URL(req.url).searchParams.get("owner") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) return Response.json({ error: "bad owner" }, { status: 400 });
  try {
    const r = await rpc<{ value: number }>("getBalance", [owner, { commitment: "processed" }], 4000);
    return Response.json({ sol: r.value / 1e9 }, { headers: { "cache-control": "no-store" } });
  } catch (e) { return Response.json({ error: String((e as Error).message) }, { status: 502 }); }
}
