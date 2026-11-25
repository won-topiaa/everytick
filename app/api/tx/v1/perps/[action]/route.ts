import { PublicKey } from "@solana/web3.js";
import { closeOn, openOn, positionsOf, tradeMarkets } from "@/features/perps/server/venuetrade";
import { jupExecute } from "@/features/perps/server/venuetrade/jupiter";
import { phoenixBook, phoenixCancel, phoenixClose, phoenixCollateral, phoenixOrder, poolClose, poolOpen, venueOf, type Problem } from "@/features/botapi/model/perps";
import { readTx } from "@/features/botapi/model/txcheck";
import { body, caller, fail, ok } from "@/features/botapi/server/gate";
import { ROLE, WEB_URL } from "@/lib/server/role";
import { ordersFromChain, traderFromChain } from "@/features/perps/server/traderchain";
export const dynamic = "force-dynamic";
/**
 * Perps through the trading API: /api/tx/v1/perps/<action>.
 *   GET  markets     ?venue=phoenix|jupiter|gmx   what can be traded, with price, leverage and size step
 *   GET  positions                                the key's wallet: Phoenix positions, orders, collateral; pool positions
 *   POST order       {venue, …}                   an unsigned order for the wallet to sign
 *   POST close       {venue, …}                   the same, closing a position (all of it, or a fraction on Phoenix)
 *   POST cancel      {symbol, sequence?, …}       Phoenix: one resting order, or every one in the market
 *   POST collateral  {action, amount}             Phoenix: USDC in or out
 *   POST account                                  Phoenix: opening the trading account (sign, then account-submit)
 *   POST account-submit {tx}                      Phoenix: the signed account opening, co-signed by Phoenix
 *   POST execute     {action, tx}                 Jupiter: an order its keeper co-signs ("submit": "venue")
 * Every transaction is for the key's wallet and paid by it; the venue's builder checks it by simulation.
 */
const isProblem = (r: unknown): r is Problem => typeof r === "object" && r !== null && "problem" in r;
const own = () => (ROLE === "worker" ? WEB_URL : "http://127.0.0.1:" + (process.env.PORT || 3000));

type Row = { symbol: string; mark: number | null; maxLeverage: number; baseLotsDecimals: number; takerFee: number; makerFee: number; tick: number };
async function phoenixRows(): Promise<Row[]> {
  const r = await fetch(own() + "/api/live/markets", { cache: "no-store", signal: AbortSignal.timeout(4000) }).catch(() => null);
  return r?.ok ? (((await r.json()) as { markets?: Row[] }).markets || []) : [];
}
/** One try at Phoenix's API: resting orders (not in the trader account), and whole accounts for spline makers. */
type ApiSub = { subaccountIndex: number; collateral?: string; positions?: unknown[]; orders?: unknown[] };
async function apiSubs(base: string, wallet: string): Promise<ApiSub[] | null> {
  const r = await fetch(base + "/v1/trader/state/" + wallet + "?traderPdaIndex=0", { cache: "no-store", signal: AbortSignal.timeout(4000) }).catch(() => null);
  if (!r) return null;
  if (r.status === 404) return [];
  if (!r.ok) return null;
  const j = (await r.json().catch(() => null)) as { snapshot?: { subaccounts?: ApiSub[] } } | null;
  return j ? j.snapshot?.subaccounts || [] : null;
}

/**
 * The wallet's Phoenix account: positions and collateral from the trader accounts on chain, through our own node
 * (no per-host limit, unlike Phoenix's API, which this host shares with every screen); resting orders, which live
 * in each market's book and not in the account, from the API when it answers. An account that quotes with splines
 * settles its fills later, so for it the API's account is the one used (features/perps/model/traderchain.ts).
 * `ordersRead` and `exact` say what could be read.
 */
async function phoenixState(wallet: string, withOrders = false) {
  const base = (process.env.DATA_API_URL || "https://perp-api.phoenix.trade").replace(/\/$/, "");
  const [chain, rows] = await Promise.all([traderFromChain(wallet), phoenixRows()]);
  // resting orders from the books on chain; the API only for spline makers (their account lags) or when the chain
  // could not name every subaccount (features/perps/server/traderchain.ts)
  const books = withOrders && !chain.splines ? await ordersFromChain(chain).catch(() => null) : null;
  const api = chain.splines || (withOrders && !books?.complete) ? await apiSubs(base, wallet) : null;
  const subaccounts = chain.splines && api
    ? api.map((a) => ({ ...a, orders: a.orders || [] }))
    : chain.snapshot.subaccounts.map((s) => ({ ...s, orders: books?.complete ? books.bySub.get(s.subaccountIndex) || [] : api?.find((o) => o.subaccountIndex === s.subaccountIndex)?.orders || books?.bySub.get(s.subaccountIndex) || [] }));
  const decimals = Object.fromEntries(rows.map((m) => [m.symbol, m.baseLotsDecimals]));
  const open = subaccounts.length > 0;
  return { decimals, slot: chain.slot, ordersRead: !withOrders || !!books?.complete || api !== null, exact: !chain.splines || api !== null,
    book: phoenixBook({ open, state: { snapshot: { subaccounts } }, decimals }, Object.fromEntries(rows.map((m) => [m.symbol, m.mark]))) };
}

/** Our order service (relay/server.mjs), the one the terminal's orders go through. */
async function relay(req: Record<string, unknown>): Promise<Response> {
  let r: Response;
  try {
    r = await fetch("http://127.0.0.1:" + (process.env.RELAY_PORT || "8791") + "/tx", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req), signal: AbortSignal.timeout(20_000) });
  } catch { return fail("upstream", "The order service is restarting. Try again in a few seconds.", 503); }
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; tx?: string; message?: string; code?: string; needsCosign?: boolean; signature?: string };
  if (j.ok && j.tx) return ok({ venue: "phoenix", tx: j.tx, submit: j.needsCosign ? "account-submit" : "send" });
  if (j.ok && j.signature !== undefined) return ok({ venue: "phoenix", signature: j.signature });
  if (j.code === "network") return fail("upstream", j.message || "The network is not answering. Try again in a moment.", 503);
  return fail(j.code === "rejected" ? "rejected" : "bad_request", j.message || "The order was not prepared.", j.code === "rejected" ? 422 : 400);
}

/** The wallet must be one of the transaction's signers and have signed (a venue's own signer may pay for it). */
const signedBy = (tx: unknown, wallet: string): string | null => {
  if (typeof tx !== "string" || tx.length > 4000) return "Send {tx} with the signed transaction in base64.";
  const t = readTx(new Uint8Array(Buffer.from(tx, "base64")));
  if (!t.ok) return t.message;
  const me = t.signers.find((s) => new PublicKey(s.key).toBase58() === wallet);
  if (!me) return "This transaction is not this key's wallet's.";
  return me.signed ? null : "The transaction is not signed yet.";
};

export async function GET(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const c = caller(req, "read");
  if (c instanceof Response) return c;
  const want = venueOf(new URL(req.url).searchParams.get("venue"));
  if (action === "markets") {
    const [all, rows] = await Promise.all([tradeMarkets(), phoenixRows()]);
    const step = new Map(rows.map((m) => [m.symbol, m]));
    const markets = all.markets.filter((m) => !want || m.venue === want).map((m) => {
      const p = m.venue === "phoenix" ? step.get(m.id) : undefined;
      return { venue: m.venue, market: m.id, symbol: m.symbol, price: m.price, maxLeverage: m.maxLeverage, pay: m.pay, minCollateralUsd: m.minCollateralUsd,
        ...(p ? { sizeStep: 10 ** -p.baseLotsDecimals, tick: p.tick, takerFee: p.takerFee, makerFee: p.makerFee } : {}) };
    });
    return ok({ markets, down: all.down });
  }
  if (action === "positions") {
    const wantPhoenix = !want || want === "phoenix";
    const [ph, pools] = await Promise.all([wantPhoenix ? phoenixState(c.wallet, true).catch(() => null) : null, want === "phoenix" ? null : positionsOf(c.wallet)]);
    const unread = [...(pools?.failed || []), ...(wantPhoenix && (!ph || !ph.exact) ? ["phoenix"] : []), ...(ph && !ph.ordersRead ? ["phoenix-orders"] : [])];
    return ok({ wallet: c.wallet, slot: ph?.slot ?? null, phoenix: ph ? ph.book : null, positions: [...(ph?.book.positions || []), ...(pools?.positions || [])], unread });
  }
  return fail("not_found", "GET /perps/markets or /perps/positions.", 404);
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!["order", "close", "cancel", "collateral", "account", "account-submit", "execute"].includes(action)) return fail("not_found", "No such perps call. See the Trading API docs.", 404);
  const c = caller(req, "build");
  if (c instanceof Response) return c;
  const b = (await body<Record<string, unknown>>(req)) || {};
  const venue = venueOf(b.venue ?? "phoenix");
  if (!venue) return fail("bad_request", "venue is phoenix, jupiter or gmx.", 400);
  const w = c.wallet;
  try {
    if (action === "order") {
      if (venue === "phoenix") { const r = phoenixOrder(b, w); return isProblem(r) ? fail("bad_request", r.problem, 400) : relay(r); }
      const r = poolOpen(venue, b, w);
      if (isProblem(r)) return fail("bad_request", r.problem, 400);
      const built = await openOn(r);
      return ok({ venue, tx: built.tx, submit: built.submit, action: built.action, quote: built.quote });
    }
    if (action === "close") {
      if (venue === "phoenix") {
        const ph = await phoenixState(w).catch(() => null);
        if (!ph || !ph.exact) return fail("upstream", "Your Phoenix account could not be read just now. Try again in a moment.", 502);
        const sub = Number(b.subaccount ?? 0), sym = String(b.symbol || "").toUpperCase();
        const pos = ph.book.positions.find((p) => p.symbol === sym && p.subaccount === sub);
        const dec = Number(ph.decimals[sym] ?? 0) || 0;
        const r = phoenixClose(b, w, pos ? { size: pos.size, step: 10 ** -dec } : null);
        return isProblem(r) ? fail("bad_request", r.problem, 400) : relay(r);
      }
      const r = poolClose(venue, b, w);
      if (isProblem(r)) return fail("bad_request", r.problem, 400);
      const built = await closeOn(r);
      return ok({ venue, tx: built.tx, submit: built.submit, action: built.action, quote: built.quote });
    }
    if (venue !== "phoenix" && action !== "execute") return fail("bad_request", "This call is for Phoenix only.", 400);
    if (action === "cancel") { const r = phoenixCancel(b, w); return isProblem(r) ? fail("bad_request", r.problem, 400) : relay(r); }
    if (action === "collateral") { const r = phoenixCollateral(b, w); return isProblem(r) ? fail("bad_request", r.problem, 400) : relay(r); }
    if (action === "account") return relay({ kind: "register", authority: w });
    if (action === "account-submit") {
      const why = signedBy(b.tx, w);
      return why ? fail("bad_request", why, 400) : relay({ kind: "submit-account", authority: w, tx: b.tx });
    }
    // execute: Jupiter's keeper co-signs and sends it
    if (b.venue !== "jupiter" || (b.action !== "increase-position" && b.action !== "decrease-position")) return fail("bad_request", "execute is for Jupiter orders whose submit is venue: send {venue: \"jupiter\", action, tx}.", 400);
    const why = signedBy(b.tx, w);
    if (why) return fail(why.includes("wallet's") ? "not_your_wallet" : "bad_request", why, why.includes("wallet's") ? 403 : 400);
    return ok({ venue, signature: await jupExecute(b.action, b.tx as string) });
  } catch (e) {
    const m = String((e as Error)?.message || e).slice(0, 200);
    return fail("rejected", m || "The venue refused this order.", 422);
  }
}
