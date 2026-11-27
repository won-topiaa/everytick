import { alphaRefuse } from "@/features/points/server/alphapass";
/**
 * Stocks through StockMesh, our own aggregator (engine on the primary host, 127.0.0.1:19193; program Am6Xc88x…):
 *   POST status                      what it can trade now (proactively kept warm every 6 s so lanes stay 10/10 ready)
 *   POST quote     {instrument, side, notional, notionalAsset, maxSlippageBps, productMint?}
 *   POST prepare   {quoteId, owner}  → an unsigned transaction for the owner's wallet
 *   POST submit    {quoteId, preparedId, owner, signedTransactionBase64}
 *   POST orders    {owner, preparedId?, offset?, revision?}   (the signed-in wallet's own only)
 *   POST portfolio {owner}
 * The calls and their checks are xtxc's, reused unchanged (features/stocks/server/stockmesh). The engine's bearer
 * token stays on the server; no key ever leaves the wallet. Under /api/swap/tx* because the CDN passes POST there and
 * sends it to the primary, where the engine runs.
 */
import { stocklanaOrders, stocklanaPortfolio, stocklanaPrepare, stocklanaQuote, stocklanaStatus, stocklanaSubmit } from "@/features/stocks/server/stockmesh/stocklana-execution";
import { ServiceExchangeError } from "@/features/stocks/server/stockmesh/service-exchange/errors";
import { sender } from "@/features/perps/server/sender";
import { sessionFrom } from "@/features/points/server/http";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

const g = globalThis as unknown as {
  __etSmStatus?: { at: number; value: unknown; inflight?: Promise<unknown> };
  __etSmWarmTimer?: ReturnType<typeof setInterval>;
  __etSmQuotes?: Map<string, { at: number; value: unknown }>;
  __etSmQuoteInflight?: Map<string, Promise<unknown>>;
  __etSmPortfolio?: Map<string, { at: number; value: unknown }>;
  __etSmPortfolioInflight?: Map<string, Promise<unknown>>;
};

const quoteCache = (g.__etSmQuotes ??= new Map());
const quoteInflight = (g.__etSmQuoteInflight ??= new Map());
const portfolioCache = (g.__etSmPortfolio ??= new Map());
const portfolioInflight = (g.__etSmPortfolioInflight ??= new Map());

async function refreshStatus(): Promise<unknown> {
  const st = (g.__etSmStatus ??= { at: 0, value: null });
  if (st.inflight) return st.inflight;
  st.inflight = stocklanaStatus()
    .then((value) => {
      st.at = Date.now();
      st.value = value;
      return value;
    })
    .catch(() => {
      const fallback = st.value && Date.now() - st.at < 30_000 ? st.value : { status: "unavailable", products: [] };
      st.at = Date.now();
      st.value = fallback;
      return fallback;
    })
    .finally(() => { st.inflight = undefined; });
  return st.inflight;
}

function ensureKeepWarm() {
  if (g.__etSmWarmTimer || process.env.ET_STANDBY === "1" || !process.env.SKEW_STOCKLANA_ENGINE_URL) return;
  g.__etSmWarmTimer = setInterval(() => {
    void refreshStatus();
  }, 6_000);
  g.__etSmWarmTimer.unref?.();
}

async function cachedStatus() {
  ensureKeepWarm();
  const st = g.__etSmStatus;
  if (st?.value && Date.now() - st.at < 5_000) return st.value;
  return refreshStatus();
}

async function fastQuote(b: unknown) {
  ensureKeepWarm();
  const key = typeof b === "object" && b ? JSON.stringify(b) : "";
  const now = Date.now();
  if (key) {
    const hit = quoteCache.get(key);
    if (hit && now - hit.at < 400) return hit.value;
    const busy = quoteInflight.get(key);
    if (busy) return busy;
  }
  const run = (async () => {
    try {
      return await stocklanaQuote(b);
    } catch (e) {
      // If stockmesh-api just restarted or its lazy lane expired, wake it locally on loopback (<25ms) and retry once.
      if (e instanceof ServiceExchangeError && e.code === "STOCKLANA_STATE_STALE") {
        await refreshStatus();
        await new Promise((ok) => setTimeout(ok, 180));
        return await stocklanaQuote(b);
      }
      throw e;
    }
  })();
  if (key) {
    quoteInflight.set(key, run);
    run.then((value) => {
      if (quoteCache.size > 128) quoteCache.clear();
      quoteCache.set(key, { at: Date.now(), value });
    }).catch(() => undefined).finally(() => { quoteInflight.delete(key); });
  }
  return run;
}

async function fastPortfolio(b: unknown) {
  const owner = typeof b === "object" && b && typeof (b as { owner?: unknown }).owner === "string"
    ? (b as { owner: string }).owner
    : "";
  const now = Date.now();
  if (owner) {
    const hit = portfolioCache.get(owner);
    if (hit && now - hit.at < 4_000) return hit.value;
    const busy = portfolioInflight.get(owner);
    if (busy) return busy;
  }
  const run = stocklanaPortfolio(b);
  if (owner) {
    portfolioInflight.set(owner, run);
    run.then((value) => {
      if (portfolioCache.size > 512) portfolioCache.clear();
      portfolioCache.set(owner, { at: Date.now(), value });
    }).catch(() => undefined).finally(() => { portfolioInflight.delete(owner); });
  }
  return run;
}

async function fastSubmit(b: unknown, requester: string) {
  const out = await stocklanaSubmit(b, requester);
  const rec = typeof b === "object" && b ? (b as { owner?: unknown; signedTransactionBase64?: unknown }) : null;
  if (typeof rec?.owner === "string") portfolioCache.delete(rec.owner);
  // Dual-broadcast the exact user-signed wire through our multi-RPC fanout + 45ms local landing watcher
  // (same signature, zero wire mutation) so landing detection completes in ~350ms instead of waiting for finalized.
  if (typeof rec?.signedTransactionBase64 === "string") {
    try { sender().submit(rec.signedTransactionBase64); } catch { /* StockMesh submission remains authoritative */ }
  }
  return out;
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const t0 = Date.now();
  const { action } = await ctx.params;
  const fast = action === "status" || action === "quote" || action === "prepare" || action === "orders" || action === "portfolio";
  if (!allow("txs:" + action + ":" + clientIp(req), fast ? 12 : 4, fast ? 36 : 12, 30)) {
    return Response.json({ error: { code: "RATE", message: "Too many requests. Wait a moment." } }, { status: 429, headers: { "cache-control": "no-store" } });
  }
  let b: unknown = {};
  try { b = await req.json(); } catch { b = {}; }
  // the signed-in wallet (et_session), in xtxc's requester form; orders are only ever the wallet's own
  const wallet = sessionFrom(req), requester = wallet ? "solana:" + wallet : undefined;
  try {
    // asked on every Stocks board: an engine that is not there is an answer ("unavailable"), not a failure
    const out = action === "status" ? await cachedStatus()
      : action === "quote" ? await fastQuote(b)
      // a transaction is prepared and sent only for the wallet that signed in (the ticket signs in first): without a
      // session the reused calls skip their owner check, and anyone could have filled another wallet's order journal
      : action === "prepare" ? await stocklanaPrepare(b, requester ?? "solana:")
      : action === "submit" ? await fastSubmit(b, requester ?? "solana:")
      : action === "orders" ? await stocklanaOrders(b, requester ?? "solana:")
      : action === "portfolio" ? await fastPortfolio(b)
      : null;
    const headers = { "cache-control": "no-store", "x-stockmesh-ms": String(Date.now() - t0) };
    if (out == null) return Response.json({ error: { code: "NOT_FOUND", message: "Not found." } }, { status: 404, headers });
    return Response.json(out, { headers });
  } catch (e) {
    const err = e instanceof ServiceExchangeError ? e : new ServiceExchangeError("STOCKLANA_UNAVAILABLE", "Stock trading is not answering right now.", 503);
    return Response.json({ error: { code: err.code, message: err.message } }, { status: err.status, headers: { "cache-control": "no-store", "x-stockmesh-ms": String(Date.now() - t0) } });
  }
}
