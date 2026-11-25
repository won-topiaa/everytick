import { alphaRefuse } from "@/features/points/server/alphapass";
/**
 * Lending, vault and staking moves: POST /api/swap/txl/build → the unsigned transaction for the wallet to sign.
 * The path sits under /api/swap/tx* because that is one of the few patterns the CDN lets a POST through on.
 */
import { earnBuild } from "@/features/earn/server/lend/all";
import type { LendRequest } from "@/features/earn/model/lend";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const { action } = await ctx.params;
  if (action !== "build") return Response.json({ error: "not found" }, { status: 404, headers });
  if (!allow("txl:" + clientIp(req), 1, 2, 12)) return Response.json({ error: "Too many requests. Wait a moment." }, { status: 429, headers });
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return Response.json({ error: "bad json" }, { status: 400, headers }); }
  const r: LendRequest = { kind: b.kind as LendRequest["kind"], id: String(b.id || ""), action: b.action as LendRequest["action"], amount: Number(b.amount), wallet: String(b.wallet || "") };
  try { return Response.json(await earnBuild(r), { headers }); }
  catch (e) { return Response.json({ error: String((e as Error).message).slice(0, 240) }, { status: 400, headers }); }
}
