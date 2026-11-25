import { live } from "@/features/perps/server/live";
import { signSnap, type PnlSnap } from "@/features/points/server/pnlcard";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { sessionFrom } from "@/features/points/server/http";
export const dynamic = "force-dynamic";

/**
 * Sign a share card for one open position. Everything on the card is read here from the exchange
 * (entry, side, margin) and from the live mark; the caller only says which position — and must be signed in
 * as the wallet that holds it.
 *   GET ?authority=<wallet>&symbol=NVDA&sub=0[&by=<x handle>]  →  { path: "/s/p?d=…&s=…", snap }
 */
export async function GET(req: Request) {
  if (!allow("pnl-card:" + clientIp(req), 1, 4, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const q = new URL(req.url).searchParams;
  const authority = q.get("authority") || "";
  const symbol = (q.get("symbol") || "").toUpperCase();
  const subIndex = Math.max(0, Math.min(255, Number(q.get("sub")) || 0));
  const by = (q.get("by") || "").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 16);
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(authority) || !/^[A-Z0-9]{1,12}$/.test(symbol)) return Response.json({ error: "bad request" }, { status: 400 });
  // A card is a claim about your own trade: only the wallet that proved itself with a signature (the same
  // free sign-in Points uses) can mint one for its positions. Nobody can flex someone else's account.
  if (sessionFrom(req) !== authority) return Response.json({ error: "Sign in with this wallet to share its positions.", signIn: true }, { status: 401 });
  const api = process.env.DATA_API_URL?.replace(/\/$/, "");
  if (!api) return Response.json({ error: "unavailable" }, { status: 503 });
  try {
    const r = await fetch(api + "/v1/trader/state/" + authority + "?traderPdaIndex=0", { cache: "no-store", signal: AbortSignal.timeout(6000) });
    if (!r.ok) return Response.json({ error: "account not found" }, { status: 404 });
    const state = await r.json();
    const sub = (state?.snapshot?.subaccounts || []).find((x: any) => (Number(x.subaccountIndex) || 0) === subIndex);
    const pos = (sub?.positions || []).find((p: any) => p.symbol === symbol && Number(p.basePositionLots) !== 0);
    const market = live().list().find((m) => m.symbol === symbol);
    const mark = market?.mark ?? market?.mid ?? null;
    const entry = Number(pos?.entryPriceUsd);
    if (!pos || !market || !(mark && mark > 0) || !(entry > 0)) return Response.json({ error: "no open position in this market" }, { status: 404 });
    const lots = Number(pos.basePositionLots);
    const long = lots > 0;
    const size = Math.abs(lots) / 10 ** (market.baseLotsDecimals || 0);
    const move = (long ? mark / entry - 1 : 1 - mark / entry) * 100;
    const pnl = (long ? mark - entry : entry - mark) * size;
    // an isolated position has its own margin, so its return on margin is known; a cross position shares the
    // whole balance, so the honest figure is the price move
    const margin = subIndex !== 0 ? (Number(sub.collateral) || 0) / 1e6 : 0;
    const roe = margin > 0 ? (pnl / margin) * 100 : null;
    const lev = margin > 0 ? Math.max(1, Math.round((size * entry) / margin)) : null;
    const snap: PnlSnap = {
      y: symbol, d: long ? "l" : "s", e: entry, m: mark,
      p: Math.round((roe ?? move) * 100) / 100, k: roe != null ? "roe" : "move", x: lev,
      t: Math.floor(Date.now() / 1000), ...(by ? { b: by } : {}),
    };
    const signed = signSnap(snap);
    if (!signed) return Response.json({ error: "unavailable" }, { status: 503 });
    return Response.json({ path: `/s/p?d=${signed.d}&s=${signed.s}`, snap }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
}
