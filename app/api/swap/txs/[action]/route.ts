import { alphaRefuse } from "@/features/points/server/alphapass";
/**
 * Stocks through StockMesh, our own aggregator (engine on the primary host, 127.0.0.1:19193; program Am6Xc88x…):
 *   POST status                      what it can trade now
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
import { sessionFrom } from "@/features/points/server/http";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

let statusCache: { at: number; value: unknown } | null = null;
async function cachedStatus() {
  if (statusCache && Date.now() - statusCache.at < 15_000) return statusCache.value;
  const value = await stocklanaStatus().catch(() => ({ status: "unavailable", products: [] }));
  statusCache = { at: Date.now(), value };
  return value;
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const { action } = await ctx.params;
  const fast = action === "quote" || action === "prepare" || action === "orders";
  if (!allow("txs:" + action + ":" + clientIp(req), fast ? 8 : 3, fast ? 24 : 10, 30)) return Response.json({ error: { code: "RATE", message: "Too many requests. Wait a moment." } }, { status: 429, headers });
  let b: unknown = {};
  try { b = await req.json(); } catch { b = {}; }
  // the signed-in wallet (et_session), in xtxc's requester form; orders are only ever the wallet's own
  const wallet = sessionFrom(req), requester = wallet ? "solana:" + wallet : undefined;
  try {
    // asked on every Stocks board: an engine that is not there is an answer ("unavailable"), not a failure
    const out = action === "status" ? await cachedStatus()
      : action === "quote" ? await stocklanaQuote(b)
      // a transaction is prepared and sent only for the wallet that signed in (the ticket signs in first): without a
      // session the reused calls skip their owner check, and anyone could have filled another wallet's order journal
      : action === "prepare" ? await stocklanaPrepare(b, requester ?? "solana:")
      : action === "submit" ? await stocklanaSubmit(b, requester ?? "solana:")
      : action === "orders" ? await stocklanaOrders(b, requester ?? "solana:")
      : action === "portfolio" ? await stocklanaPortfolio(b)
      : null;
    if (out == null) return Response.json({ error: { code: "NOT_FOUND", message: "Not found." } }, { status: 404, headers });
    return Response.json(out, { headers });
  } catch (e) {
    const err = e instanceof ServiceExchangeError ? e : new ServiceExchangeError("STOCKLANA_UNAVAILABLE", "Stock trading is not answering right now.", 503);
    return Response.json({ error: { code: err.code, message: err.message } }, { status: err.status, headers });
  }
}
