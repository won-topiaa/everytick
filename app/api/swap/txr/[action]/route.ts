/**
 * Virtual Prop-AMM Multi-Venue Perp Router API: /api/swap/txr/[action]
 *
 * Lives under /api/swap/tx* so CloudFront passes GET & POST cleanly and nginx routes directly to `et_worker`
 * (with `et_web` fallback).
 *   GET  /api/swap/txr/depth?symbol=SOL   -> Unified 3-venue depth ladder (Phoenix + Jupiter + GMX)
 *   POST /api/swap/txr/quote              -> Optimal zero-inventory split quote (<5ms warm)
 *   POST /api/swap/txr/build              -> Parallel unsigned leg TXs + Agave sim + 8-point audit gate
 *   POST /api/swap/txr/bundle             -> Atomic same-slot Jito bundle submission (2-5 signed txs)
 *   POST /api/swap/txr/status             -> Jito bundle landing status
 *   POST /api/swap/txr/close              -> 1-click Meta-Position partial/full close bundle
 */
import { alphaRefuse } from "@/features/points/server/alphapass";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";
import { buildVirtualAmmClose, buildVirtualAmmOpen, getUnifiedDepth, quoteVirtualAmm } from "@/features/perps/server/virtual-amm";
import { bundleStatus, sendBundle } from "@/features/intent/server/atomic";
import type { Side, TradeVenue } from "@/features/perps/model/venuetrade";
import type { MetaLeg } from "@/features/perps/model/metaposition";

export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
const SYM = /^[A-Za-z0-9._-]{1,24}$/;
const VENUES = new Set<TradeVenue>(["phoenix", "jupiter", "gmx"]);

export async function GET(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (action !== "depth") return Response.json({ error: "not found" }, { status: 404, headers });
  if (!allow("txr-depth:" + clientIp(req), 2, 20, 90)) {
    return Response.json({ error: "rate limited" }, { status: 429, headers });
  }
  const symbol = (new URL(req.url).searchParams.get("symbol") || "").trim();
  if (!SYM.test(symbol)) return Response.json({ error: "symbol required" }, { status: 400, headers });
  try {
    return Response.json(await getUnifiedDepth(symbol), { headers: { "cache-control": "public, max-age=1" } });
  } catch (e) {
    return Response.json({ error: String((e as Error).message || "depth unavailable") }, { status: 502, headers });
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const { action } = await ctx.params;
  const ip = clientIp(req);

  const input = await readObjectBody<Record<string, unknown>>(req, 16_384);
  if (!input.ok) return Response.json({ ok: false, error: "Invalid request body." }, { status: input.status, headers });
  const b = input.value;

  try {
    if (action === "quote") {
      if (!allow("txr-quote:" + ip, 2, 16, 80)) {
        return Response.json({ ok: false, error: "Too many quote requests. Wait a moment." }, { status: 429, headers });
      }
      const symbol = String(b.symbol || "").trim();
      const side: Side = b.side === "short" ? "short" : "long";
      const sizeUsd = Number(b.sizeUsd || 0);
      const leverage = Number(b.leverage || 5);
      const orderType = b.orderType === "limit" ? "limit" : "market";
      const limitPrice = b.limitPrice != null ? Number(b.limitPrice) : undefined;
      const holdHours = b.holdHours != null ? Number(b.holdHours) : 4;
      const allowedVenues = Array.isArray(b.venues)
        ? (b.venues as unknown[]).filter((v): v is TradeVenue => typeof v === "string" && VENUES.has(v as TradeVenue))
        : undefined;
      if (!SYM.test(symbol)) return Response.json({ ok: false, error: "Invalid market symbol." }, { status: 400, headers });
      const res = await quoteVirtualAmm({ symbol, side, sizeUsd, leverage, orderType, limitPrice, holdHours, allowedVenues });
      return Response.json(res, { status: 200, headers });
    }

    if (action === "build") {
      if (!allow("txr-build:" + ip, 1, 5, 20)) {
        return Response.json({ ok: false, error: "Too many order builds. Wait a moment." }, { status: 429, headers });
      }
      const symbol = String(b.symbol || "").trim();
      const wallet = String(b.wallet || "").trim();
      const side: Side = b.side === "short" ? "short" : "long";
      const sizeUsd = Number(b.sizeUsd || 0);
      const leverage = Number(b.leverage || 5);
      const slippageBps = Number(b.slippageBps ?? 50);
      const orderType = b.orderType === "limit" ? "limit" : "market";
      const limitPrice = b.limitPrice != null ? Number(b.limitPrice) : undefined;
      const holdHours = b.holdHours != null ? Number(b.holdHours) : 4;
      const allowedVenues = Array.isArray(b.venues)
        ? (b.venues as unknown[]).filter((v): v is TradeVenue => typeof v === "string" && VENUES.has(v as TradeVenue))
        : undefined;
      if (!SYM.test(symbol)) return Response.json({ ok: false, error: "Invalid market symbol." }, { status: 400, headers });
      const built = await buildVirtualAmmOpen({ wallet, symbol, side, sizeUsd, leverage, slippageBps, orderType, limitPrice, holdHours, allowedVenues });
      return Response.json(built, { status: 200, headers });
    }

    if (action === "close") {
      if (!allow("txr-close:" + ip, 1, 5, 20)) {
        return Response.json({ ok: false, error: "Too many close requests. Wait a moment." }, { status: 429, headers });
      }
      const symbol = String(b.symbol || "").trim();
      const wallet = String(b.wallet || "").trim();
      const side: Side = b.side === "short" ? "short" : "long";
      const fraction = Number(b.fraction ?? 1);
      const slippageBps = Number(b.slippageBps ?? 100);
      const legs = Array.isArray(b.legs) ? (b.legs as MetaLeg[]) : [];
      if (!SYM.test(symbol)) return Response.json({ ok: false, error: "Invalid market symbol." }, { status: 400, headers });
      const built = await buildVirtualAmmClose({ wallet, symbol, side, fraction, slippageBps, legs });
      return Response.json(built, { status: 200, headers });
    }

    if (action === "bundle") {
      if (!allow("txr-bundle:" + ip, 1, 3, 12)) {
        return Response.json({ ok: false, error: "Too many bundle submissions. Wait a moment." }, { status: 429, headers });
      }
      const txs = Array.isArray(b.txs) ? (b.txs as unknown[]).filter((t): t is string => typeof t === "string") : [];
      const id = await sendBundle(txs);
      return Response.json({ ok: true, id }, { status: 200, headers });
    }

    if (action === "status") {
      if (!allow("txr-status:" + ip, 2, 12, 60)) {
        return Response.json({ ok: false, error: "Too many status checks." }, { status: 429, headers });
      }
      const st = await bundleStatus(String(b.id || ""));
      return Response.json({ ok: true, ...st }, { status: 200, headers });
    }

    return Response.json({ ok: false, error: "not found" }, { status: 404, headers });
  } catch (e) {
    return Response.json(
      { ok: false, error: String((e as Error).message || "Virtual AMM router error.").slice(0, 240) },
      { status: 400, headers },
    );
  }
}
