import { alphaRefuse } from "@/features/points/server/alphapass";
/**
 * Providing liquidity and withdrawing it: POST /api/swap/txp/add { wallet, mint, pool, position, x, y, width } and
 * POST /api/swap/txp/remove { wallet, position } → the unsigned transaction and what it does (features/earn/server/lpmove.ts).
 * Under /api/swap/tx* because that is one of the few patterns the CDN lets a POST through on.
 */
import { buildAdd, buildRemove } from "@/features/earn/server/lpmove";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const { action } = await ctx.params;
  if (action !== "add" && action !== "remove") return Response.json({ error: "not found" }, { status: 404, headers });
  if (!allow("txp:" + clientIp(req), 1, 1, 8)) return Response.json({ error: "Too many requests. Wait a moment." }, { status: 429, headers });
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return Response.json({ error: "bad json" }, { status: 400, headers }); }
  const s = (k: string) => (typeof b[k] === "string" ? (b[k] as string).slice(0, 64) : "");
  try {
    return Response.json(action === "add"
      ? await buildAdd({ wallet: s("wallet"), mint: s("mint"), pool: s("pool"), position: s("position"), x: s("x"), y: s("y"), width: s("width") })
      : await buildRemove({ wallet: s("wallet"), position: s("position") }), { headers });
  } catch (e) { return Response.json({ error: String((e as Error).message).slice(0, 260) }, { status: 400, headers }); }
}
