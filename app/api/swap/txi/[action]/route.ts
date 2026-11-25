import { alphaRefuse } from "@/features/points/server/alphapass";
/**
 * Atomic execution (features/intent): several legs signed once, landing together or not at all.
 *   POST build  {wallet, legs: LegRequest[]} → {mode: "single"|"bundle", txs: [{tx, legs, bytes}], tipLamports, checked, legs: [{id, what, venue}]}
 *   POST bundle {txs: signed base64[]}       → {id}
 *   POST status {id}                         → {state, slot?, signatures?}
 * A single transaction is sent like any other (POST /api/send). Under /api/swap/tx* because the CDN passes POST
 * there and nginx sends it to the worker, where the venues' builders run.
 *
 * Each leg is built by the builder its ticket already uses (Earn's, the swap's, the perp venues'), which checks
 * and simulates it on its own; the legs are then read back into instructions and packed.
 */
import { earnBuild } from "@/features/earn/server/lend/all";
import type { LendRequest } from "@/features/earn/model/lend";
import { buildSwap, quote } from "@/features/spot/server/swap";
import { openOn } from "@/features/perps/server/venuetrade";
import type { OpenRequest } from "@/features/perps/model/venuetrade";
import { buildAtomic, bundleStatus, legFromTx, sendBundle } from "@/features/intent/server/atomic";
import { Refusal, type Leg } from "@/features/intent/model/atomic";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const say = (e: unknown, status = 400) => Response.json({ error: String((e as Error)?.message || e).slice(0, 240) }, { status, headers });

export type LegRequest =
  | { kind: "earn"; id: string; lend: Omit<LendRequest, "wallet">; what: string }
  | { kind: "swap"; id: string; from: string; to: string; /** raw units of `from` */ amount: string; slippageBps?: number; what: string }
  | { kind: "perp"; id: string; open: Omit<OpenRequest, "wallet">; what: string };

async function buildLeg(wallet: string, r: LegRequest): Promise<Leg> {
  if (!r || typeof r.id !== "string" || !/^[a-z0-9-]{1,24}$/i.test(r.id) || typeof r.what !== "string") throw new Refusal("A step was not understood.");
  const what = r.what.slice(0, 80);
  if (r.kind === "earn") {
    const built = await earnBuild({ ...r.lend, wallet });
    return legFromTx(built.tx, wallet, { id: r.id, venue: r.lend.kind === "hylo" ? "Hylo" : r.lend.kind === "reserve" ? "Kamino" : "Earn", what });
  }
  if (r.kind === "swap") {
    if (!ADDRESS.test(r.from) || !ADDRESS.test(r.to) || !/^\d{1,20}$/.test(r.amount)) throw new Refusal(`"${what}" was not understood.`);
    const q = await quote(r.from, r.to, r.amount, Math.max(10, Math.min(500, r.slippageBps ?? 50)), 24);
    const built = await buildSwap(q, wallet, "fast");
    return legFromTx(built.swapTransaction, wallet, { id: r.id, venue: "Jupiter", what, gives: { mint: r.to, min: q.otherAmountThreshold } });
  }
  if (r.kind === "perp") {
    const built = await openOn({ ...r.open, wallet });
    // a venue whose keeper co-signs cannot be combined: its transaction goes back through the venue
    if (built.submit !== "send") throw new Refusal(`"${what}" needs ${r.open.venue === "jupiter" ? "Jupiter's" : "the venue's"} keeper to co-sign, so it cannot be combined with other steps.`);
    return legFromTx(built.tx, wallet, { id: r.id, venue: r.open.venue === "jupiter" ? "Jupiter Perps" : "GMX", what });
  }
  throw new Refusal("A step of a kind we do not build.");
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const { action } = await ctx.params;
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return Response.json({ error: "bad json" }, { status: 400, headers }); }
  if (action === "build") {
    if (!allow("txi:" + clientIp(req), 1, 2, 10)) return say("Too many requests. Wait a moment.", 429);
    const wallet = String(b.wallet || ""), asked = Array.isArray(b.legs) ? (b.legs as LegRequest[]) : [];
    if (!ADDRESS.test(wallet)) return say("Connect a wallet first.");
    if (!asked.length || asked.length > 6) return say("Between one and six steps.");
    try {
      // one at a time: each builder has its own upstream allowance (the swap service's is shared by the whole site)
      const legs: Leg[] = [];
      for (const r of asked) legs.push(await buildLeg(wallet, r));
      const built = await buildAtomic(wallet, legs);
      return Response.json({ ...built, legs: legs.map((l) => ({ id: l.id, what: l.what, venue: l.venue })) }, { headers });
    } catch (e) { return say(e); }
  }
  if (action === "bundle") {
    if (!allow("txib:" + clientIp(req), 1, 1, 6)) return say("Too many requests. Wait a moment.", 429);
    const txs = Array.isArray(b.txs) ? (b.txs as unknown[]).filter((t): t is string => typeof t === "string") : [];
    try { return Response.json({ id: await sendBundle(txs) }, { headers }); } catch (e) { return say(e, 502); }
  }
  if (action === "status") {
    if (!allow("txis:" + clientIp(req), 2, 10, 60)) return say("Too many requests.", 429);
    try { return Response.json(await bundleStatus(String(b.id || "")), { headers }); } catch (e) { return say(e); }
  }
  return Response.json({ error: "not found" }, { status: 404, headers });
}
