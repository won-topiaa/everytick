/**
 * Scout's tools: the live reads a model may call (markets, book, movers, news, whales, liquidations, options, the
 * trader's own record and positions, token risk) and the few actions it may propose. Shared by Scout's bar
 * (app/api/agent/route.ts) and the personal agent's gateway (features/agent/server/gateway.ts), so both read
 * the same numbers the same way. Moved out of the route on 2026-11-17, unchanged.
 */
import { live } from "../../perps/server/live";
import { ROLE, WEB_URL } from "../../../lib/server/role";
import { egressFetch } from "../../../lib/server/egress";
import { matchNews, headlines } from "@/features/asset/server/news";
import { planOrder } from "@/features/scout/model/pulse";
import { describe, snapshot } from "@/features/asset/server/options";

export type Markets = ReturnType<ReturnType<typeof live>["list"]>;
export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
export interface Ctx { focus: string; text: string; markets: Markets; feeBps: number | null; authority: string | null }

export const TOOLS: ToolSpec[] = [
  { name:"find_similar_market_regimes", description:"Find historical chart patterns using completed candles. Give the sample count, historical dates, score, observed return and differing indicators. Use an exact mint for Solana spot. Returns are historical and before fees.", parameters:{type:"object",properties:{symbol:{type:"string"},market_type:{type:"string",enum:["market","crypto","stock","spot"]},timeframe:{type:"string",enum:["1s","15s","1m","5m","15m","1h","4h","1d"]},window_size:{type:"integer",enum:[30,60,120]}},required:["symbol","timeframe"]} },
  { name: "get_scout_decision", description: "Read Everytick Cloud decision evidence for a connected market or wallet, including held-out skill, probability when supported, or observed figures. Use overview for cross-product context about one asset, or earn, lending, staking, lp, migration, spot, stocks, preipo, perps, predict, swap, portfolio, news, venues, options or chain. For rates give a ticker then select an exact row id. Spot uses a mint. Predict keys are polymarket:YES_TOKEN or kalshi:SERIES:TICKER. Swap uses inputMint:outputMint:rawAmount.", parameters: {type:"object", properties:{scope:{type:"string"},asset:{type:"string"}},required:["scope"]} },
  { name: "get_market", description: "Live numbers for one market: mark, oracle, 24h change, 24h volume, funding rate and next funding, open interest, max leverage, fees, trading hours.", parameters: { type: "object", properties: { symbol: { type: "string", description: "Market symbol such as SOL, BTC, NVDA, GOLD" } }, required: ["symbol"] } },
  { name: "get_book", description: "Best bid and ask, spread and the depth of the top levels for one market.", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
  { name: "get_movers", description: "Screener across every market: top gainers, top losers, volume leaders, highest and lowest funding. Use for questions like what is moving, what is hot, where is funding extreme.", parameters: { type: "object", properties: { limit: { type: "number" } } } },
  { name: "get_news", description: "Recent headlines tagged to one market.", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
  { name: "get_whales", description: "Large accounts on one market or across all: positions, long/short lean in USD, recent opens and closes, big prints.", parameters: { type: "object", properties: { symbol: { type: "string" } } } },
  { name: "get_liquidations", description: "The liquidation map of one market across Phoenix and Jupiter Perps, from every open position read on chain: USD of longs liquidated within 2, 5 and 10% below the mark and of shorts above it, per venue, compared with an hour and a day ago, and positions taken as liquidated in the last day. Pass hours_ago to read the map as it stood then (history is kept every five minutes).", parameters: { type: "object", properties: { symbol: { type: "string" }, hours_ago: { type: "number", description: "Read the map as it stood this many hours ago." } }, required: ["symbol"] } },
  { name: "get_history", description: "One market through time, from Everytick's own record (kept every five minutes): mark, funding and open interest now against 1 hour, 24 hours and 7 days ago, the average funding over the last day and week, and each venue's latest funding or borrow rate. Use for questions about how funding, open interest or price have changed, or what they were at some point.", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
  { name: "get_options", description: "Options positioning for one market: call wall, put wall, gamma flip, max pain, expected move, IV, skew, put/call OI.", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
  { name: "get_my_record", description: "The connected trader's own trading record on perps, counted from their fills: closed trades, how many won, average win and loss, by market, by side, by hour, by how long they held, how they exited, what happened to trades opened within 10 minutes of a loss, and the last seven days. Use for any question about how the trader themselves trades.", parameters: { type: "object", properties: {} } },
  { name: "test_stop_rule", description: "Replay the connected trader's own closed trades with a stop a given percent from each entry, against Everytick's bars, and compare with what actually happened. Use for 'what if I had used an N% stop'.", parameters: { type: "object", properties: { stopPct: { type: "number", description: "distance of the stop from the entry, in percent, e.g. 2" } }, required: ["stopPct"] } },
  { name: "get_token_risk", description: "The risk audit of one Solana token (not a listed perp market): who launched it and what they hold, insiders, top holders, mint and freeze authority, liquidity, flow of buys and sells, risk score and findings. Give a name, a ticker or a mint address.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "get_positions", description: "The trader's own account on Everytick: free collateral, open positions with entry, mark, PnL and liquidation estimate, resting orders. Only available when a wallet is connected.", parameters: { type: "object", properties: {} } },
  { name: "draft_order", description: "Draft an order on the trader's ticket from the live mark. Never places it; the trader reviews and signs. Use when they ask to buy, sell, long, short, or size a trade.", parameters: { type: "object", properties: { symbol: { type: "string" }, side: { type: "string", enum: ["long", "short"] }, leverage: { type: "number" }, marginUsd: { type: "number", description: "Collateral to commit in USD" } }, required: ["symbol", "side", "marginUsd"] } },
  { name: "open_market", description: "Switch the chart and ticket to a market (opens it in a tab).", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
  { name: "open_options", description: "Open the options tab for a market with levels, gamma by strike and the chart.", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
  { name: "open_lens", description: "Open a Lens tab: price, book, news and funding for one market on a page.", parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] } },
  { name: "open_board", description: "Open the options board: every market with a chain against its walls and gamma flip.", parameters: { type: "object", properties: {} } },
  { name: "create_alert", description: "Create an in-app alert for a market: a price crossing, funding, or news.", parameters: { type: "object", properties: { symbol: { type: "string" }, kind: { type: "string", enum: ["price", "funding", "news"] }, price: { type: "number" }, direction: { type: "string", enum: ["above", "below"] }, label: { type: "string" } }, required: ["symbol", "kind", "label"] } },
];

export const usdShort = (n: number) => { const a = Math.abs(n); return a >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M" : a >= 1e3 ? "$" + (n / 1e3).toFixed(0) + "k" : "$" + n.toFixed(0); };

/** One tool call → either a finished reply for the client, or text the model reads before continuing. */
export async function runTool(name: string, args: Record<string, string | number>, ctx: Ctx): Promise<{ done: Record<string, unknown> } | { content: string }> {
  const { focus, text, markets, feeBps } = ctx;
  if(name==="find_similar_market_regimes"){
    try {
      const {parseInput}=await import("@/features/similarity/model");
      const {similarity}=await import("@/features/similarity/service");
      const r=await similarity(parseInput({...args,symbol:args.symbol||focus}));
      return {content:JSON.stringify({symbol:r.symbol,timeframe:r.timeframe,status:r.status,coverage:r.coverage,summary_stats:r.summary_stats,matches:r.matches.map(({symbol,end_time,score,closest,furthest})=>({symbol,date_utc:new Date(end_time*1000).toISOString(),score,closest,furthest}))})};
    } catch(e){return {content:e instanceof Error?e.message:"Chart history is unavailable."};}
  }
  if(name==="get_scout_decision"){
    try {
      const {decision}=await import("./decide");
      return {content:JSON.stringify(await decision(String(args.scope||""),String(args.asset||""),ctx.authority))};
    } catch { return {content:"The requested Scout source or instrument is unavailable."}; }
  }
  const symbol = String(args.symbol || focus).toUpperCase();
  const market = markets.find((m) => m.symbol.toUpperCase() === symbol) || markets.find((m) => (m.name || "").toLowerCase() === String(args.symbol || "").toLowerCase());
  if (name === "draft_order") {
    if (!market?.mark) return { content: "No live mark for " + symbol + "; the order cannot be drafted right now." };
    const plan = planOrder({ symbol: market.symbol, side: String(args.side).toLowerCase() === "short" ? "short" : "long", leverage: Math.max(1, Math.min(market.maxLeverage, Number(args.leverage) || 5)), marginUsd: Number(args.marginUsd) }, market.mark, market.dp, market.takerFee, feeBps, market.maxLeverage);
    if (!plan) return { content: "Could not size that order." };
    const sizeText = Number(plan.size.toFixed(Math.max(0, market.baseLotsDecimals ?? 4))).toString();
    return { done: { kind: "order", text: `Drafted: ${plan.side} ${sizeText} ${market.symbol} at ${plan.leverage}x with $${Number(args.marginUsd)} margin, entry ≈ ${plan.entry}${plan.liquidation ? ", liquidation ≈ " + plan.liquidation : ""}. Review it on the ticket, then sign.`, plan } };
  }
  if (name === "open_options") return { done: await optionsReply(market?.symbol || symbol, text, markets) };
  if (name === "open_lens" && market) return { done: { kind: "lens", symbol: market.symbol, text: "Opened " + market.symbol + " Lens: price, book, news and funding on one page." } };
  if (name === "open_market") return market ? { done: { kind: "market", symbol: market.symbol, text: "Switched to " + market.symbol + "-PERP." } } : { content: symbol + " is not listed on Everytick." };
  if (name === "open_board") return { done: { kind: "board", text: "Opened the options board: every market with a chain, where it sits against its walls and gamma flip." } };
  if (name === "create_alert") {
    const price = Number(args.price) || undefined;
    const dir = args.direction === "below" ? "below" : args.direction === "above" ? "above" : undefined;
    const label = String(args.label || (market?.symbol || symbol) + (price ? " " + (dir || "crosses") + " " + price : " " + String(args.kind || "price")));
    return { done: { kind: "alert", text: "Alert is on for " + label + ".", alert: { symbol: market?.symbol || symbol, kind: String(args.kind || "price"), label, price, dir } } };
  }
  let content = "No data.";
  if (name === "get_market") {
    if (!market) return { content: symbol + " is not listed on Everytick." };
    content = JSON.stringify({ symbol: market.symbol, name: market.name, mark: market.mark, oracle: market.oracle, change24hPct: market.change != null ? +(market.change * 100).toFixed(2) : null, volume24hUsd: market.volume, fundingRatePctPerInterval: market.funding != null ? +market.funding.toFixed(4) : null, fundingIntervalSec: market.fundingInterval, openInterestUsd: market.openInterest != null && market.mark ? Math.round(market.openInterest * market.mark) : null, maxLeverage: market.maxLeverage, takerFeePct: market.takerFee * 100, makerFeePct: market.makerFee * 100, hours: market.hours || market.session || "24/7", pricePrecision: market.dp });
  }
  if (name === "get_movers") {
    const n = Math.max(3, Math.min(10, Number(args.limit) || 5));
    const rows = markets.filter((m) => m.mark != null);
    const pick = (list: Markets) => list.slice(0, n).map((m) => `${m.symbol} ${m.change != null ? (m.change >= 0 ? "+" : "") + (m.change * 100).toFixed(2) + "%" : ""} ${m.mark} vol ${usdShort(m.volume || 0)}${m.funding != null ? " funding " + m.funding.toFixed(4) + "%" : ""}`);
    content = JSON.stringify({
      gainers: pick(rows.filter(m => m.change != null).sort((a, b) => (b.change || 0) - (a.change || 0))),
      losers: pick(rows.filter(m => m.change != null).sort((a, b) => (a.change || 0) - (b.change || 0))),
      volume: pick([...rows].sort((a, b) => (b.volume || 0) - (a.volume || 0))),
      highestFunding: pick([...rows].sort((a, b) => (b.funding || 0) - (a.funding || 0)).slice(0, 3)),
      lowestFunding: pick([...rows].sort((a, b) => (a.funding || 0) - (b.funding || 0)).slice(0, 3)),
      breadth: { up: rows.filter((m) => (m.change || 0) > 0).length, down: rows.filter((m) => (m.change || 0) < 0).length },
    });
  }
  if (name === "get_whales") {
    const { whalesDescribe } = await import("@/features/perps/server/whales");
    content = await whalesDescribe(market?.symbol || null, market?.dp ?? 2);
  }
  if (name === "get_liquidations") {
    const { liqDescribe } = await import("@/features/perps/server/liqmap");
    const sym = market?.symbol || symbol, ago = Number(args.hours_ago) || 0;
    if (ago > 0) {
      const { mapAt } = await import("@/features/perps/server/liqstore");
      const { within } = await import("@/features/perps/model/liqmap");
      const at = Date.now() / 1000 - ago * 3600;
      let old: Awaited<ReturnType<typeof mapAt>> = null;
      try { old = mapAt(sym, at); } catch { old = null; }
      content = !old || at - old.time > Math.max(1800, ago * 1800) ? "No liquidation map is held for " + sym + " " + ago + " hours ago (history starts when the map was first kept)."
        : JSON.stringify({ symbol: sym, asOf: new Date(old.time * 1000).toISOString(), mark: old.mark, markNow: market?.mark ?? null, venues: old.venues, within2pct: within(old, 0.02), within5pct: within(old, 0.05), within10pct: within(old, 0.1), note: "longs: USD liquidated by a fall of that size; shorts: by a rise" });
    } else content = await liqDescribe(sym);
  }
  if (name === "get_history") {
    const { historySpan, tickAt, ticksBetween, venueTicksBetween } = await import("@/features/perps/server/markethistory");
    const sym = market?.symbol || symbol, now = Math.floor(Date.now() / 1000);
    try {
      const span = historySpan(sym);
      if (!span.from) content = "No history is held for " + sym + " yet (it is written every five minutes from when the record began).";
      else {
        const ago = (sec: number) => { const t = tickAt(sym, now - sec); return t && now - sec - t.time < Math.max(900, sec * 0.25) ? { mark: t.mark, fundingPctPerInterval: t.funding, openInterest: t.oi } : null; };
        const mean = (hours: number) => { const xs = ticksBetween(sym, now - hours * 3600, now, 600).map((t) => t.funding).filter((v): v is number => v != null); return xs.length >= 3 ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toPrecision(4) : null; };
        const latest = new Map<string, { fundingYear: number | null; borrowLong: number | null; borrowShort: number | null; oiUsd: number | null }>();
        for (const v of venueTicksBetween(sym, now - 3 * 3600, now)) latest.set(v.venue, { fundingYear: v.fundingYear, borrowLong: v.borrowLong, borrowShort: v.borrowShort, oiUsd: v.oiUsd });
        content = JSON.stringify({ symbol: sym, recordSince: new Date(span.from * 1000).toISOString(), now: { mark: market?.mark ?? null, fundingPctPerInterval: market?.funding ?? null, openInterest: market?.openInterest ?? null },
          hourAgo: ago(3600), dayAgo: ago(86_400), weekAgo: ago(604_800), meanFunding24h: mean(24), meanFunding7d: mean(168), venues: Object.fromEntries(latest), note: "null means the record does not reach that far back; venue rates are yearly fractions" });
      }
    } catch { content = "The market record is not readable right now."; }
  }
  if (name === "get_positions") {
    if (!ctx.authority) return { content: "No wallet connected. Ask the trader to connect their wallet first." };
    try {
      const base = process.env.DATA_API_URL?.replace(/\/$/, "") || "";
      const state = await egressFetch(base + "/v1/trader/state/" + ctx.authority + "?traderPdaIndex=0", { lane: "trade", timeoutMs: 6000 }).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { snapshot?: { subaccounts?: { subaccountIndex: number; collateral: string | number; positions?: { marketIndex?: number; market?: string; baseLots?: string | number; size?: string | number; entryPrice?: string | number; side?: string }[]; orders?: unknown[] }[] } } | null;
      const subs = state?.snapshot?.subaccounts || [];
      const collateral = subs.reduce((s, x) => s + (Number(x.collateral) || 0), 0) / 1e6;
      const positions = subs.flatMap((x) => (x.positions || []).map((p) => ({ sub: x.subaccountIndex, ...p })));
      const orders = subs.reduce((s, x) => s + (x.orders || []).length, 0);
      content = JSON.stringify({ freeCollateralUsd: +collateral.toFixed(2), openPositions: positions.length, positions: positions.slice(0, 12), restingOrders: orders, note: "Sizes are raw Phoenix lots per subaccount; the Positions tab shows them in base units with PnL and liquidation." });
    } catch { content = "Account data is not reachable right now."; }
  }
  if (name === "get_options") {
    const snap = await snapshot(market?.symbol || symbol).catch(() => null);
    content = !snap || "error" in snap ? "No listed options for " + symbol + "." : JSON.stringify({
      venue: snap.venue, proxy: snap.proxy ? snap.ticker : null, asof: new Date(snap.asof).toISOString(), perp: snap.perp,
      callWall: snap.levels.callWall, putWall: snap.levels.putWall, gammaFlip: snap.levels.flip, maxPain: snap.levels.maxPain,
      expiry: snap.levels.major, expectedMove: snap.levels.move, atmIv: snap.levels.atmIv, skew25: snap.levels.rr25, putCallOi: snap.levels.pcOi,
    });
  }
  if (name === "get_my_record" || name === "test_stop_rule") {
    if (!ctx.authority) return { content: "No wallet connected. Ask the trader to connect their wallet first." };
    try {
      const { tripsFor, whatIfFor } = await import("@/features/scout/server/record");
      const { recordOf, weekWords, whatIfWords, cutWords, ENOUGH } = await import("@/features/scout/model/record");
      if (name === "test_stop_rule") {
        const pct = Number(args.stopPct);
        if (!(pct >= 0.2 && pct <= 50)) return { content: "A stop between 0.2% and 50% can be tested." };
        content = whatIfWords(await whatIfFor(ctx.authority, pct));
      } else {
        const trips = await tripsFor(ctx.authority), r = recordOf(trips), say = (cs: { key: string }[]) => (cs as Parameters<typeof cutWords>[0][]).slice(0, 6).map((c) => c.key + " → " + cutWords(c));
        content = !r.trips ? "This wallet has no closed perp trades on Phoenix that we can read." : JSON.stringify({
          closedTrades: r.trips, stillOpen: r.open, enoughForRates: r.enough, minimumForRates: ENOUGH, feesPaidUsd: +r.fees.toFixed(2),
          all: cutWords(r.total), byMarket: say(r.byMarket), bySide: say(r.bySide), byHourUtc: say(r.byHour), byHold: say(r.byHold), byExit: say(r.byExit),
          openedWithin10MinOfALoss: cutWords(r.afterLoss.soon), otherTrades: cutWords(r.afterLoss.rest), atTwiceUsualSizeOrMore: cutWords(r.bySize.big), atUsualSize: cutWords(r.bySize.usual),
          lastSevenDays: weekWords(trips, Math.floor(Date.now() / 1000)), note: "Counted from the wallet's last 1,000 fills on Phoenix. Amounts are after fees. Leverage is not in the fills.",
        });
      }
    } catch { content = "The trader's record is not reachable right now."; }
  }
  if (name === "get_token_risk") {
    const q = String(args.query || "").trim().slice(0, 64);
    if (q.length < 2) return { content: "No token named." };
    try {
      const { tokenDetail, searchTokens } = await import("@/features/spot/server/tokens");
      const { intelPeek } = await import("@/features/scout/server/intel");
      const { tokenBrief } = await import("@/features/scout/server/tokenbrief");
      const mint = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q) ? q : (await searchTokens(q)).items[0]?.mint;
      const t = mint ? await tokenDetail(mint).catch(() => null) : null;
      content = t ? tokenBrief(t, intelPeek(t.mint)) : "No Solana token found for \"" + q + "\". A mint address always finds its token.";
    } catch { content = "The token audit is not reachable right now."; }
  }
  if (name === "get_book") {
    const book = await hubBookFull(market?.symbol || symbol);
    content = book ? JSON.stringify(book) : "No book for " + symbol + ".";
  }
  if (name === "get_news") {
    const items = matchNews(await headlines(), market?.symbol || symbol, market?.name || symbol).slice(0, 5);
    content = items.map((item) => `${item.source} (${new Date(item.time).toISOString().slice(0, 16)}): ${item.title}`).join("\n") || "No stories tagged " + symbol + ".";
  }
  return { content };
}

async function hubBookFull(symbol: string) {
  let book: { bids: [number, number][]; asks: [number, number][] } | undefined;
  if (ROLE === "worker") {
    const j = await fetch(WEB_URL + "/api/live/book?symbol=" + encodeURIComponent(symbol), { cache: "no-store", signal: AbortSignal.timeout(1500) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null) as { book?: { bids: [number, number][]; asks: [number, number][] } | null } | null;
    book = j?.book ?? undefined;
  } else {
    book = (live() as unknown as { books: Map<string, { bids: [number, number][]; asks: [number, number][] }> }).books.get(symbol);
  }
  if (!book) return null;
  const bid = book.bids[0]?.[0] ?? null, ask = book.asks[0]?.[0] ?? null;
  const sum = (rows: [number, number][]) => +rows.slice(0, 10).reduce((s, r) => s + r[1], 0).toFixed(2);
  return { bid, ask, spreadPct: bid && ask ? +(((ask - bid) / ((ask + bid) / 2)) * 100).toFixed(4) : null, bidDepth10: sum(book.bids), askDepth10: sum(book.asks), topBids: book.bids.slice(0, 5), topAsks: book.asks.slice(0, 5) };
}

export async function optionsReply(symbol: string, text: string, markets: { symbol: string; dp: number }[]) {
  const snap = await snapshot(symbol).catch(() => null);
  if (!snap || "error" in snap) {
    return { kind: "open", text: symbol + " has no listed options I can read. Crypto comes from Deribit, stocks and ETFs from Cboe; the options board lists every market with a chain." };
  }
  const dp = markets.find((m) => m.symbol === snap.symbol)?.dp ?? 2;
  const ask = text.split("\n")[0].trim();
  const title = ask.length > 0 && ask.length <= 28 ? ask : snap.symbol + " Options";
  return { kind: "options", symbol: snap.symbol, title, text: describe(snap, dp) };
}
