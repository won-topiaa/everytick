import {
  compileUniversalIntent,
  extractUnknownTicker,
  type CompileContext,
  type LiveLendSnap,
  type LiveMarketSnap,
  type LiveMultiplySnap,
  type LivePredictSnap,
} from "@/features/intent/model/universal-compiler";
import { findToken } from "@/features/intent/server/token";
import { live } from "@/features/perps/server/live";
import { earnBook } from "@/features/earn/server/lend/all";
import { listMultiPoolAtomicMarkets } from "@/features/earn/server/multipool";
import { getPredictEvents } from "@/features/predict/server/events";
import { allow, clientIp } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

let cachedCtx: { at: number; ctx: Omit<CompileContext, "resolvedSpot"> } | null = null;
let inflightCtx: Promise<Omit<CompileContext, "resolvedSpot">> | null = null;

async function loadLiveContext(): Promise<Omit<CompileContext, "resolvedSpot">> {
  if (cachedCtx && Date.now() - cachedCtx.at < 12_000) return cachedCtx.ctx;
  if (inflightCtx) return inflightCtx;
  inflightCtx = (async () => {
    const markets: LiveMarketSnap[] = live()
      .list()
      .map((m) => ({
        symbol: m.symbol,
        mark: m.mark ?? null,
        changePct: m.change ?? null,
        funding: m.funding ?? null,
        maxLeverage: m.maxLeverage ?? null,
        category: m.category,
      }));

    const [lendRes, multRes, predRes] = await Promise.allSettled([
      earnBook(),
      listMultiPoolAtomicMarkets(),
      getPredictEvents("polymarket", "trending"),
    ]);

    const lendPools: LiveLendSnap[] = [];
    if (lendRes.status === "fulfilled" && lendRes.value) {
      const b = lendRes.value;
      for (const r of b.reserves || []) lendPools.push({ kind: "reserve", id: r.id, symbol: r.symbol, apy: r.supplyApy, tvlUsd: r.suppliedUsd });
      for (const j of b.jup || []) lendPools.push({ kind: "jup", id: j.id, symbol: j.symbol, apy: j.apy, tvlUsd: j.tvlUsd });
      for (const v of b.vaults || []) lendPools.push({ kind: "vault", id: v.id, symbol: v.symbol, name: v.name, apy: v.apy, tvlUsd: v.tvlUsd });
      for (const s of b.stake || []) lendPools.push({ kind: "stake", id: s.id, symbol: s.symbol, name: s.name, apy: s.apy, tvlUsd: s.tvlUsd });
      for (const h of b.hylo || []) lendPools.push({ kind: "hylo", id: h.id, symbol: h.symbol, name: h.name, apy: h.apy || 0, role: h.role, leverage: h.leverage });
    }

    const multiplyPools: LiveMultiplySnap[] = [];
    if (multRes.status === "fulfilled" && Array.isArray(multRes.value)) {
      for (const m of multRes.value as unknown as Array<Record<string, unknown>>) {
        multiplyPools.push({
          protocol: String(m.protocol || "kamino"),
          symbol: String(m.symbol || m.collateralSymbol || "SOL"),
          mint: typeof m.mint === "string" ? m.mint : undefined,
          collReserveId: typeof m.collReserveId === "string" ? m.collReserveId : undefined,
          debtReserveId: typeof m.debtReserveId === "string" ? m.debtReserveId : undefined,
          reserveId: typeof m.reserveId === "string" ? m.reserveId : undefined,
          vaultId: typeof m.vaultId === "number" ? m.vaultId : undefined,
          maxLeverage: Number(m.maxLeverage) || 4,
          netApy: typeof m.netApy === "number" ? m.netApy : null,
        });
      }
    }

    const predictEvents: LivePredictSnap[] = [];
    if (predRes.status === "fulfilled" && predRes.value?.events) {
      for (const ev of predRes.value.events.slice(0, 20)) {
        const m = ev.markets.find((x) => x.yes > 0.02 && x.yes < 0.98) || ev.markets[0];
        if (!m) continue;
        predictEvents.push({
          provider: "polymarket",
          eventId: ev.id,
          marketId: m.id,
          title: ev.title,
          outcome: m.team?.name || m.title || ev.title,
          yes: m.yes,
          no: m.no,
          image: (ev as unknown as { image?: string | null }).image ?? null,
          volume24h: ev.volume24h,
        });
      }
    }

    const ctx = { markets, lendPools, multiplyPools, predictEvents };
    cachedCtx = { at: Date.now(), ctx };
    return ctx;
  })().finally(() => {
    inflightCtx = null;
  });
  return inflightCtx;
}

export async function POST(req: Request) {
  if (!allow("txi-compile:" + clientIp(req), 2, 12, 60)) {
    return Response.json({ error: "Too many requests. Wait a moment." }, { status: 429, headers });
  }
  let body: { text?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400, headers });
  }
  const text = String(body?.text ?? "").slice(0, 400);
  const baseCtx = await loadLiveContext();

  // If user typed a long-tail Solana token ticker not in Phoenix Perps, resolve live mint/logo from our 100k+ registry
  let resolvedSpot: CompileContext["resolvedSpot"] = null;
  const candTicker = extractUnknownTicker(text);
  if (candTicker && !baseCtx.markets.some((m) => m.symbol.toUpperCase() === candTicker)) {
    try {
      const found = await findToken(candTicker);
      if (found?.mint) {
        resolvedSpot = {
          mint: found.mint,
          symbol: found.symbol || candTicker,
          name: found.name,
          logo: (found as { icon?: string; image?: string }).icon || (found as { image?: string }).image || null,
          price: (found as { price?: number }).price ?? null,
        };
      }
    } catch { /* ignore lookup miss */ }
  }

  const compiled = compileUniversalIntent(text, { ...baseCtx, resolvedSpot });
  return Response.json(compiled, { headers });
}
