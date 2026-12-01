/**
 * CloudFront POST-safe ultra-low-latency 1-round-trip spot execution endpoint (`/api/swap/txd`).
 *
 * 1. For Pump.fun bonding-curve & PumpSwap AMM tokens: builds and simulates the TX locally on
 *    1ms Agave RPC (`127.0.0.1:8899`) with zero external aggregator HTTP round-trips (<5ms!).
 * 2. For all other Solana DEX tokens (Raydium, Meteora, Orca, LaunchLab, etc.): transparently
 *    falls back in the same single POST to DFlow JIT Router / Metis (`quote()` + `buildSwap()`).
 */
import { readObjectBody } from "@/lib/server/request-body";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { readCookie } from "@/features/points/server/http";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { buildDirectPumpSwap } from "@/features/spot/server/directpump";
import { SOL, buildSwap, quote } from "@/features/spot/server/swap";

export const dynamic = "force-dynamic";
const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  if (!allow("swaptxd:" + clientIp(req), 2, 24, 60)) {
    return Response.json({ ok: false, error: "rate limited" }, { status: 429 });
  }
  const input = await readObjectBody<{
    user?: string;
    mint?: string;
    side?: "buy" | "sell";
    amountAtoms?: string;
    slippageBps?: number;
    priority?: "normal" | "fast" | "turbo";
    closeEmptyAta?: boolean;
  }>(req, 8192);
  if (!input.ok) return Response.json({ ok: false, error: "Invalid swap request." }, { status: input.status });

  const b = input.value;
  const user = String(b.user || "");
  const mint = String(b.mint || "");
  const side = b.side === "sell" ? "sell" : "buy";
  const amountAtoms = String(b.amountAtoms || "");
  if (!KEY.test(user) || !KEY.test(mint) || mint === SOL || !/^[1-9][0-9]{0,20}$/.test(amountAtoms)) {
    return Response.json({ ok: false, error: "Valid user, non-SOL mint, and positive amountAtoms required." }, { status: 400 });
  }

  const slippageBps = Math.max(30, Math.min(2500, Math.round(Number(b.slippageBps || 300))));
  const priority = b.priority === "turbo" || b.priority === "normal" ? b.priority : "fast";
  const t0 = Date.now();

  try {
    // Path A: Zero-hop local Agave RPC Pump.fun / PumpSwap Direct TX (<5ms)
    const direct = await buildDirectPumpSwap({
      user,
      mint,
      side,
      amountAtoms,
      slippageBps,
      priority,
      closeEmptyAta: Boolean(b.closeEmptyAta),
    });
    if (direct.ok) {
      return Response.json(direct, { headers: { "cache-control": "no-store" } });
    }
    if (!direct.fallback) {
      return Response.json({ ok: false, error: direct.reason }, { status: 400 });
    }

    // Path B: Automatic single-hop fallback to DFlow JIT Router / Metis
    const inMint = side === "buy" ? SOL : mint;
    const outMint = side === "buy" ? mint : SOL;
    const q = await quote(inMint, outMint, amountAtoms, slippageBps, 24);
    const built = await buildSwap(q, user, priority, readCookie(req, "et_ref"));
    return Response.json(
      {
        ok: true,
        tx: built.swapTransaction,
        route: q.router === "dflow" ? "dflow" : "jup",
        expectedOut: q.outAmount,
        minOut: q.otherAmountThreshold,
        feeLamports: String(built.feeLamports || 0),
        blockHeight: built.lastValidBlockHeight,
        latencyMs: Date.now() - t0,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return Response.json({ ok: false, error: String((e as Error).message || "Swap build failed.") }, { status: 502 });
  }
}
