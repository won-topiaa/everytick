import { live } from "@/features/perps/server/live";
import { createHash } from "node:crypto";
import { ordersFromChain, traderFromChain, traderSnapshot } from "@/features/perps/server/traderchain";
import { collateralAssets } from "@/features/perps/server/collateral-assets";
import { retainedBps, solCollateralUsd, type SolMargin } from "@/features/perps/model/solcollateral";
import { egressFetch } from "@/lib/server/egress";
export const dynamic = "force-dynamic";

function api() {
  const u = process.env.DATA_API_URL?.replace(/\/$/, "");
  if (!u) throw new Error("DATA_API_URL is not set");
  return u;
}

/**
 * One page of Phoenix's API, asked once for everyone who wants it.
 *
 * Phoenix limits each host. Every reader of this route (six blocks, each polling) used to make six calls in a row,
 * so on live a single connected trader spent the host's allowance: on 18 Nov 2026 the same account's answer came
 * back with orders one time, trades the next and funding never, and the screen said "No trade yet" for a trader with
 * fills. Now a page is kept for `ttl`, asked once while a question is in flight, and when Phoenix does not answer the
 * last good page is given again for up to ten minutes. `ok: false` means there is nothing to give: the caller says
 * "not answering", which is not the same as "empty". A 404 is an answer (the trader has none).
 */
interface Page { at: number; v: unknown }
const pages = new Map<string, Page>(), asking = new Map<string, Promise<{ ok: boolean; v: unknown; stale?: boolean }>>();
const KEEP_MS = 600_000, MAX_PAGES = 4000;
function page(path: string, ttl: number, keep = KEEP_MS): Promise<{ ok: boolean; v: unknown; stale?: boolean }> {
  const hit = pages.get(path), now = Date.now();
  if (hit && now - hit.at < ttl) return Promise.resolve({ ok: true, v: hit.v });
  const going = asking.get(path);
  if (going) return going;
  const job = (async () => {
    // a deadline: Phoenix's API is rate-limited per IP; route user account/history reads across our clean secondary EIPs
    const r = await egressFetch(api() + path, { lane: "trade", timeoutMs: 8_000, maxWaitOn429Ms: 1000 }).catch(() => null);
    const answered = !!r && (r.ok || r.status === 404);
    if (answered) {
      const v = r!.status === 404 ? null : await r!.json().catch(() => undefined);
      if (v !== undefined) {
        if (pages.size >= MAX_PAGES) { const old = pages.keys().next().value; if (old) pages.delete(old); }
        pages.delete(path); pages.set(path, { at: Date.now(), v });
        return { ok: true, v };
      }
    }
    return hit && Date.now() - hit.at < keep ? { ok: true, v: hit.v, stale: true } : { ok: false, v: null };
  })().finally(() => asking.delete(path));
  asking.set(path, job);
  return job;
}
// (an account's state is never given stale: positions ten minutes old are worse than the chain's, which the route reads next)
async function getJson(path: string, ttl = 2_000, keep = 0): Promise<any> { return (await page(path, ttl, keep)).v; }

/** the history pages a trader's account has, by the name this route gives them */
const HISTORY: Record<string, (a: string) => string> = {
  orders: (a) => "/v1/trader/" + a + "/order-history?limit=50",
  trades: (a) => "/v1/trader/" + a + "/trades-history?limit=50",
  funding: (a) => "/v1/trader/" + a + "/funding-history?limit=50",
  liquidations: (a) => "/v1/users/" + a + "/liquidation-history?limit=50",
};

// Phoenix's SOL collateral discount line, from the order relay (it reads Phoenix's global configuration), ten minutes
let margin: { at: number; v: SolMargin | null } | null = null;
async function solMargin(authority: string): Promise<SolMargin | null> {
  if (margin && Date.now() - margin.at < 600_000) return margin.v;
  // Asked once for everyone, and never waited on for more than a quarter of a second: the call to the relay may
  // take up to four, and it sat inside the reading of every account with SOL posted. The last line known is used
  // meanwhile (none yet: the SOL is counted from the next reading on).
  if (!marginAsk) {
    marginAsk = fetch("http://127.0.0.1:" + (process.env.RELAY_PORT || "8791") + "/tx", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "sol-margin", authority }), signal: AbortSignal.timeout(4000) })
      .then((x) => (x.ok ? x.json() : null)).catch(() => null)
      .then((r: any) => {
        const v = r?.ok ? { minBps: Number(r.minBps), maxBps: Number(r.maxBps), maxGlobal: String(r.maxGlobal) } : null;
        margin = { at: v ? Date.now() : Date.now() - 540_000, v: v || margin?.v || null };   // a failure is asked again in a minute
        marginAsk = null;
        return margin.v;
      });
  }
  return Promise.race([marginAsk, new Promise<SolMargin | null>((ok) => setTimeout(() => ok(margin?.v ?? null), 250))]);
}
let marginAsk: Promise<SolMargin | null> | null = null;
/**
 * The SOL posted to the cross account, in dollars, twice, because they are two different questions:
 *   counted: what Phoenix counts it for as margin (less than its price: 80% for a small amount). It is what an
 *            order can be sized from, and nothing else.
 *   worth:   what it would sell for now. It is what the trader has.
 * Until 19 Nov 2026 only the first existed and every total on the screen added it: a wallet with 0.46 SOL posted
 * read $6.69 short (owner, wallet 6PCX…Bgue: "$40 넘게 있는데 $29.74").
 */
async function spotUsd(state: any, authority: string): Promise<{ counted: number | null; worth: number | null }> {
  const rows = (state?.snapshot?.subaccounts?.find((s: any) => Number(s.subaccountIndex) === 0)?.spotCollaterals || []).filter((c: any) => Number(c.balance) > 0);
  if (rows.some((r: any) => r.symbol !== "SOL")) {
    const registry = await collateralAssets().catch(() => []);
    const markets = live().list() as { assetId?: number; oracle?: number | null; mark: number | null }[];
    let worth = 0, counted = 0;
    for (const row of rows) {
      const asset = registry.find(a => a.symbol === row.symbol);
      const market = asset?.marketIndex != null ? markets.find(m => m.assetId === asset.marketIndex) : undefined;
      const price = market?.oracle || market?.mark;
      if (!asset || !price) return { worth: null, counted: null };
      const atoms = BigInt(row.balance);
      const keep = retainedBps(atoms, { minBps: asset.minDiscountBps, maxBps: asset.maxDiscountBps, maxGlobal: asset.globalCap });
      if (keep == null) return { worth: null, counted: null };
      const value = Number(atoms) / 10 ** asset.decimals * price;
      worth += value; counted += value * keep / 10_000;
    }
    return { counted, worth };
  }
  const sol = state?.snapshot?.subaccounts?.find((s: any) => Number(s.subaccountIndex) === 0)?.spotCollaterals?.find((c: any) => c.symbol === "SOL");
  if (!sol) return { counted: 0, worth: 0 };
  const lamports = BigInt(String(sol.balance || "0").replace(/\D/g, "") || "0");
  if (lamports === 0n) return { counted: 0, worth: 0 };
  const px = live().list().find((m) => m.symbol === "SOL")?.mark ?? null;
  let m = await solMargin(authority);
  if (!m) {
    const solAsset = (await collateralAssets().catch(() => [])).find((a) => a.symbol === "SOL");
    if (solAsset) m = { minBps: solAsset.minDiscountBps, maxBps: solAsset.maxDiscountBps, maxGlobal: solAsset.globalCap };
  }
  return { counted: solCollateralUsd(lamports, px, m), worth: px && px > 0 ? (Number(lamports) / 1e9) * px : null };
}

/**
 * A trader's account, read from the chain through our own node: collateral, positions with their take profits and
 * stops, and (unless `light`) resting orders from the books. Phoenix's API is asked only for what the chain cannot
 * give: an account that quotes with splines (its account on chain lags its fills), a book that could not be read,
 * or the chain not answering at all.
 *
 * Until 18 Nov 2026 it was the other way round: Phoenix first, the chain when Phoenix failed. On live Phoenix always
 * failed (it limits each host), so every reading spent a refused call first, and take profits and stops, which were
 * only read from Phoenix, were never shown.
 */
interface Answer { body: Record<string, unknown>; fp: string }
const answers = new Map<string, { at: number; p: Promise<Answer | null> }>();
function account(authority: string, light: boolean, fresh: boolean): Promise<Answer | null> {
  const key = authority + (light ? "|l" : "|f"), hit = answers.get(key), now = Date.now();
  if (hit && !fresh && now - hit.at < 700) return hit.p;
  const p = build(authority, light, fresh);
  if (answers.size > 5000) for (const [k, v] of answers) if (now - v.at > 5000) answers.delete(k);
  answers.set(key, { at: now, p });
  p.then((v) => { if (!v && answers.get(key)?.p === p) answers.delete(key); }, () => { if (answers.get(key)?.p === p) answers.delete(key); });
  return p;
}
async function build(authority: string, light: boolean, fresh: boolean): Promise<Answer | null> {
  const api = () => getJson("/v1/trader/state/" + authority + "?traderPdaIndex=0");
  const chain = await traderSnapshot(authority, fresh).catch(() => null);
  let state: any = null;
  let preSpot: Promise<{ counted: number | null; worth: number | null }> | null = null;
  const partial: string[] = [];
  if (chain && !chain.splines) {
    preSpot = spotUsd(chain, authority);
    if (light) state = chain;
    else {
      // resting orders from the books on chain concurrently with spotUsd valuation
      const books = await ordersFromChain(chain, fresh).catch(() => null);
      if (books?.complete) state = { ...chain, snapshot: { subaccounts: chain.snapshot.subaccounts.map((s) => ({ ...s, orders: books.bySub.get(s.subaccountIndex) || [] })) } };
      else { state = (await api()) || chain; if (state === chain) partial.push("orders"); }
    }
  } else {
    // a spline maker (its account on chain lags its fills), or the chain could not be read: Phoenix. When Phoenix does
    // not answer a maker, the chain's reading is given and said to be behind, rather than nothing.
    state = await api();
    if (!state && chain) { state = chain; partial.push("fills"); if (!light) partial.push("orders"); }
  }
  if (!state) return null;
  const subs: any[] = state?.snapshot?.subaccounts || [];
  const spot = preSpot && state?.snapshot?.subaccounts?.[0]?.spotCollaterals === chain?.snapshot?.subaccounts?.[0]?.spotCollaterals
    ? await preSpot
    : await spotUsd(state, authority);
  const body: Record<string, unknown> = {
    open: subs.some((s) => Number(s.collateral) > 0 || (s.positions || []).length || (s.orders || []).length || (s.spotCollaterals || []).some((row: any) => Number(row.balance) > 0)),
    // the trader account is there, funded or not (`open` says it holds something)
    exists: subs.length > 0,
    state, orders: null, trades: null, funding: null, liquidations: null,
    decimals: Object.fromEntries(live().list().map((m) => [m.symbol, m.baseLotsDecimals])),
    spotUsd: spot.counted, spotWorthUsd: spot.worth,
    ...(partial.length ? { partial } : {}),
  };
  // what would change the screen: the subaccounts (not the slot they were read at), the SOL counted (its worth moves
  // with every tick of SOL and is taken from the markets on the screen between readings), what is unknown
  const fp = createHash("sha1").update(JSON.stringify([subs, body.spotUsd, partial])).digest("base64url").slice(0, 16);
  body.fp = fp;
  return { body, fp };
}

export async function GET(req: Request) {
  const authority = new URL(req.url).searchParams.get("authority") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(authority)) return Response.json({ open: false }, { status: 400 });
  try {
    // ?only=trades|funding|orders|liquidations: one page of history, for the tab that shows it. The screen asks
    // Phoenix itself first (from the trader's own address, which has its own allowance); this is what it falls back to.
    const only = new URL(req.url).searchParams.get("only");
    if (only) {
      const path = HISTORY[only];
      if (!path) return Response.json({ error: "No such page." }, { status: 400 });
      const got = await page(path(authority), 20_000);
      if (!got.ok) return Response.json({ error: "Phoenix's history is not answering right now." }, { status: 503, headers: { "cache-control": "no-store" } });
      return Response.json({ rows: got.v, stale: !!got.stale }, { headers: { "cache-control": "no-store" } });
    }
    if (new URL(req.url).searchParams.get("pda") === "1") {
      // the Everytick Maker subaccount
      // one account: read from chain through our own node, the API only when the chain cannot be read
      const index = Math.max(1, Math.min(100, Number(process.env.MAKER_SUBACCOUNT || 97)));
      const chain = await traderFromChain(authority, [index]).catch(() => null);
      const maker = chain && !chain.splines ? chain : await getJson("/v1/trader/state/" + authority + "?traderPdaIndex=0");
      const sub = maker?.snapshot?.subaccounts?.find((s: any) => s.subaccountIndex === index);
      return Response.json({ open: !!sub, collateral: (Number(sub?.collateral) || 0) / 1e6, positions: (sub?.positions || []).length });
    }
    // The account itself. One reading is shared by everyone who asks within 700 ms (kept below), so a trader's
    // ticket, positions, chart lines and portfolio, and each tab they have open, cost the node one read between them.
    //   ?light=1   without resting orders (no book is read)
    //   ?fresh=1   something has just been done: read now, and look at all 101 subaccounts again
    //   ?have=<fp> what the caller holds: when nothing changed the answer is { same: true }, a few bytes
    const q = new URL(req.url).searchParams, light = q.get("light") === "1";
    const got = await account(authority, light, q.get("fresh") === "1");
    // neither the chain nor Phoenix answered: say so, so a screen keeps what it last read instead of showing an empty account
    if (!got) return Response.json({ error: "The account could not be read right now." }, { status: 503, headers: { "cache-control": "no-store" } });
    if (q.get("have") && q.get("have") === got.fp) return Response.json({ same: true, fp: got.fp }, { headers: { "cache-control": "no-store" } });
    if (q.get("history") !== "1") return Response.json(got.body, { headers: { "cache-control": "no-store" } });
    // ?history=1: the four history pages too, from the kept pages (the screen reads them itself: see ?only=)
    const [orders, trades, funding, liquidations] = await Promise.all(["orders", "trades", "funding", "liquidations"].map((k) => getJson(HISTORY[k](authority), 20_000, KEEP_MS)));
    return Response.json({ ...got.body, orders, trades, funding, liquidations }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ open: false }, { status: 503 });
  }
}
