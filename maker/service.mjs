/**
 * Everytick Maker service.
 *
 * Runs every opted-in maker account: reads the price, decides the quote, replaces resting quotes when they
 * drift or near expiry, records one quote sample per minute for points (live accounts only, only when both
 * orders are confirmed resting and fresh), and stops at the loss limit.
 *
 * States: pending → active ⇄ degraded → stopping → stopped. "degraded" keeps retrying (venue or RPC trouble,
 * low fee SOL) and keeps trying to pull quotes; it never drops an account. "stopping" stays until the venue
 * shows no orders and no position.
 *
 * Accounts are managed through a loopback HTTP API guarded by MAKER_SECRET; the web app calls it after
 * checking the user's session. Keys never leave this process unsealed.
 *
 * Env: DATA_API_URL, SOLANA_RPC, POINTS_DB, MAKER_MASTER_KEY, MAKER_SECRET, MAKER_PORT (8793),
 * MAKER_LIVE=1 to allow live accounts, MAKER_TICK_MS (1500), MAKER_CU_PRICE, MAKER_SUBACCOUNT (97).
 */
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { openStore } from "./store.mjs";
import { newDelegate, delegateKeypair } from "./keys.mjs";
import { clampParams, decide, needsRequote, sample } from "./strategy.mjs";
import { createVenue } from "./venue.mjs";

const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SYMBOL = /^[A-Za-z0-9]{1,16}$/;
/** quotes expire on chain after this many slots (~60 s); they are replaced well before */
export const LIFE_SLOTS = 150;
export const QUOTE_MAX_AGE_SEC = 40;
/** never send more than one quote transaction per account in this window (fee budget) */
export const MIN_TX_GAP_SEC = 4;
const PRICE_MAX_AGE_SEC = 15;
const MIN_FEE_SOL = 0.005;

export function createMaker({ store, venue, live = false, now = () => Date.now() / 1000, log = console }) {
  const mem = new Map();
  const st = (owner) => {
    if (!mem.has(owner)) mem.set(owner, { resting: null, history: [], lastSample: 0, fails: 0, keys: new Map(), lastErr: "", lastTx: 0, busy: false, solAt: 0, sol: null });
    return mem.get(owner);
  };
  /** the signing key for the account's current delegate (a rotated delegate never signs again) */
  const keyFor = (acct) => {
    const m = st(acct.owner);
    if (!m.keys.has(acct.delegate)) { m.keys.clear(); m.keys.set(acct.delegate, delegateKeypair(acct.sealed, acct.owner)); }
    return m.keys.get(acct.delegate);
  };
  /** write a status unless the owner changed it while this tick ran */
  const move = (acct, fields) => store.setIf(acct.owner, acct.status, fields);

  async function readLive(acct, mark) {
    const a = await venue.account(acct.owner, acct.market);
    const bid = a.orders.filter((o) => o.side === "bid").sort((x, y) => y.px - x.px)[0] || null;
    const ask = a.orders.filter((o) => o.side === "ask").sort((x, y) => x.px - y.px)[0] || null;
    const equity = a.collateral + (a.entry > 0 ? a.base * (mark - a.entry) : 0);
    return { ...a, bid, ask, equity };
  }

  async function stop(acct, mark) {
    const m = st(acct.owner);
    if (acct.mode !== "live") {
      m.resting = null;
      move(acct, { status: "stopped" });
      store.event(acct.owner, "stopped", acct.reason || "stopped");
      return;
    }
    const key = keyFor(acct);
    const a = await readLive(acct, mark);
    if (!a.exists) { move(acct, { status: "stopped" }); store.event(acct.owner, "stopped", "no maker account"); return; }
    if (a.orders.length) {
      if (now() - m.lastTx >= 2) { m.lastTx = now(); await venue.cancelAll({ owner: acct.owner, delegate: key, symbol: acct.market }); }
      return; // wait for the venue to show them gone
    }
    if (Math.abs(a.base) > 0) {
      if (!(mark > 0)) return;
      if (now() - m.lastTx >= 5) { m.lastTx = now(); await venue.flatten({ owner: acct.owner, delegate: key, symbol: acct.market, base: a.base, mark }); }
      return; // wait for the position to read zero
    }
    m.resting = null;
    move(acct, { status: "stopped" });
    store.event(acct.owner, "stopped", acct.reason || "stopped");
  }

  async function stepAccount(acct, prices) {
    const m = st(acct.owner);
    const t = now();
    const px = prices.get(acct.market);
    const fresh = px && px.mark > 0 && t - px.at / 1000 <= PRICE_MAX_AGE_SEC;
    const mark = fresh ? px.mark : 0;
    if (acct.status === "stopping") return stop(acct, mark);

    const params = clampParams(acct.params);
    const paper = acct.mode !== "live";
    if (!paper && !live) {
      // live trading was switched off on this server: pull quotes, then pause
      const a = await readLive(acct, mark);
      if (a.orders.length) { await venue.cancelAll({ owner: acct.owner, delegate: keyFor(acct), symbol: acct.market }); return; }
      move(acct, { status: "paused", reason: "live trading is off on this server" });
      return;
    }
    if (mark > 0) {
      m.history.push({ t, px: mark });
      m.history = m.history.filter((h) => t - h.t <= Math.max(120, params.pauseWindowSec * 2));
    }
    const rules = await venue.rules(acct.market);

    let base = 0, equity = 0, confirmed = null, resting = m.resting;
    if (paper) {
      if (resting && mark > 0) {
        if (resting.bid && mark <= resting.bid.px) { acct.paper_base += resting.bid.base; acct.paper_cash -= resting.bid.base * resting.bid.px; store.event(acct.owner, "fill", `paper buy ${resting.bid.base} @ ${resting.bid.px}`); resting = { ...resting, bid: null }; }
        if (resting.ask && mark >= resting.ask.px) { acct.paper_base -= resting.ask.base; acct.paper_cash += resting.ask.base * resting.ask.px; store.event(acct.owner, "fill", `paper sell ${resting.ask.base} @ ${resting.ask.px}`); resting = { ...resting, ask: null }; }
        store.set(acct.owner, { paper_base: acct.paper_base, paper_cash: acct.paper_cash });
        m.resting = resting;
      }
      base = acct.paper_base;
      equity = acct.paper_cash + base * (mark || 0);
      if (acct.start_equity == null) { store.set(acct.owner, { start_equity: 0 }); acct.start_equity = 0; }
    } else {
      const key = keyFor(acct);
      if (t - m.solAt > 300 || m.sol == null) { m.solAt = t; m.sol = await venue.solBalance(key.publicKey.toBase58()); }
      const a = await readLive(acct, mark);
      if (!a.exists) { move(acct, { status: "degraded", reason: "maker account not found; finish setup" }); return; }
      if (m.sol < MIN_FEE_SOL) {
        if (a.orders.length && t - m.lastTx >= 5) { m.lastTx = t; await venue.cancelAll({ owner: acct.owner, delegate: key, symbol: acct.market }).catch(() => undefined); }
        if (acct.status !== "degraded" || acct.reason !== "add SOL to the maker key for fees") move(acct, { status: "degraded", reason: "add SOL to the maker key for fees" });
        m.solAt = t - 240; // check again within a minute
        return;
      }
      base = a.base;
      equity = a.equity;
      if (acct.start_equity == null) { store.set(acct.owner, { start_equity: equity }); acct.start_equity = equity; }
      confirmed = a.bid || a.ask ? { bid: a.bid && { px: a.bid.px, base: a.bid.base }, ask: a.ask && { px: a.ask.px, base: a.ask.base }, placedAt: m.resting?.placedAt ?? 0 } : null;
      // a quote sent moments ago may not be visible yet: trust it briefly instead of sending it again
      resting = confirmed || (m.resting && t - m.resting.placedAt < 8 ? m.resting : null);
      m.resting = resting;
    }
    if (acct.status === "degraded") { move(acct, { status: "active", reason: "recovered" }); acct.status = "active"; store.event(acct.owner, "resume", "recovered"); }
    const pnl = equity - (acct.start_equity ?? 0);

    const open = rules ? rules.status === "active" || rules.status === "postOnly" : false;
    const d = decide({ mark, index: fresh ? px.index ?? null : null, tick: rules?.tick || 0.01, lot: rules?.lot || 0, positionBase: base, pnlUsd: pnl, open, history: m.history, now: t }, params);
    if (!fresh && d.action !== "stop") Object.assign(d, { action: "pause", reason: "price feed is stale" });
    if (d.action === "stop") {
      move(acct, { status: "stopping", reason: d.reason });
      store.event(acct.owner, "stop", d.reason + " (PnL " + pnl.toFixed(2) + ")");
      return;
    }
    if (d.action === "pause") {
      if (resting && t - m.lastTx > 5) {
        if (!paper) { m.lastTx = t; await venue.cancelAll({ owner: acct.owner, delegate: keyFor(acct), symbol: acct.market }); }
        if (m.resting) store.event(acct.owner, "pause", d.reason);
        m.resting = null;
      }
      if (acct.reason !== d.reason) move(acct, { reason: d.reason });
      return;
    }
    const old = m.resting && t - m.resting.placedAt >= QUOTE_MAX_AGE_SEC;
    if ((old || needsRequote(m.resting, d, mark, params, t)) && t - m.lastTx >= (paper ? 0 : MIN_TX_GAP_SEC)) {
      if (!paper) { m.lastTx = t; await venue.quote({ owner: acct.owner, delegate: keyFor(acct), symbol: acct.market, bid: d.bid, ask: d.ask, lifeSlots: LIFE_SLOTS, tick: rules?.tick || 0.01, lot: rules?.lot || 0 }); }
      m.resting = { bid: d.bid, ask: d.ask, placedAt: t };
    }
    if (acct.reason !== d.reason) move(acct, { reason: d.reason });
    // points: live, both sides confirmed resting, young enough to still be live on chain, once per minute
    const minute = Math.floor(t / 60) * 60;
    const young = confirmed && t - confirmed.placedAt < LIFE_SLOTS * 0.4 - 5;
    if (!paper && minute > m.lastSample && young && confirmed.bid && confirmed.ask) {
      const s = sample(confirmed, mark, acct.market, t);
      if (s) { store.sample(acct.owner, s); m.lastSample = minute; }
    }
  }

  async function runOne(acct, prices) {
    const m = st(acct.owner);
    if (m.busy) return; // one slow account never holds up the others
    m.busy = true;
    try {
      await stepAccount(acct, prices);
      m.fails = 0;
    } catch (e) {
      m.fails += 1;
      const msg = (e instanceof Error ? e.message : String(e)).replace(/(api[-_]?key=)[^&\s"]+/gi, "$1***").slice(0, 200);
      if (msg !== m.lastErr) store.event(acct.owner, "error", msg);
      m.lastErr = msg;
      if (m.fails >= 10 && acct.status === "active") move(acct, { status: "degraded", reason: "venue trouble: " + msg.slice(0, 100) });
    } finally { m.busy = false; }
  }

  async function tick() {
    const accounts = store.active();
    if (!accounts.length) return;
    let prices = new Map();
    try { prices = await venue.prices(); } catch (e) { log.warn?.("maker: prices", e.message); }
    // accounts run independently; one slow account is skipped on later ticks until it finishes
    for (const acct of accounts) void runOne(acct, prices);
    await Promise.all(accounts.map((acct) => new Promise((resolve) => {
      const wait = () => (st(acct.owner).busy ? setTimeout(wait, 20) : resolve(undefined));
      wait();
    })));
  }

  /** account management for the web app (already authenticated there) */
  function handle(method, path, body) {
    const owner = String(body.owner || "");
    if (!KEY.test(owner)) return [400, { error: "owner" }];
    const acct = store.get(owner);
    if (method === "GET" && path === "/status") {
      if (!acct) return [200, { owner, account: null, live }];
      const since = Math.floor(now() / 86400) * 86400;
      const m = mem.get(owner);
      const { sealed, ...pub } = acct;
      return [200, { owner, account: { ...pub, params: clampParams(acct.params) }, resting: m?.resting || null, feeSol: m?.sol ?? null, uptimeMinutesToday: store.uptime(owner, since), events: store.events(owner), live }];
    }
    if (method === "POST" && path === "/prepare") {
      const market = String(body.market || "").toUpperCase();
      if (!SYMBOL.test(market)) return [400, { error: "market" }];
      const mode = body.mode === "live" ? "live" : "paper";
      if (mode === "live" && !live) return [409, { error: "Live trading is not enabled on this server yet." }];
      if (acct && ["active", "degraded", "stopping"].includes(acct.status)) return [409, { error: "Stop the running maker first." }];
      let keep;
      if (acct && acct.status === "pending" && acct.mode === mode) keep = { delegate: acct.delegate, sealed: acct.sealed };
      else {
        if (acct?.mode === "live") store.retire(owner, acct.delegate, acct.sealed); // its fee SOL is swept back to the owner
        const d = newDelegate(owner);
        keep = { delegate: d.pubkey, sealed: d.sealed };
      }
      const next = store.create(owner, { market, params: clampParams(body.params), mode, ...keep });
      store.event(owner, "prepared", `${mode} ${market}`);
      return [200, { delegate: next.delegate, mode, market }];
    }
    if (!acct) return [404, { error: "no maker account" }];
    if (method === "POST" && path === "/activate") {
      if (!["pending", "paused", "stopped"].includes(acct.status)) return [409, { error: "already " + acct.status }];
      store.set(owner, { status: "active", reason: null, ...(acct.status === "stopped" ? { start_equity: null, paper_base: 0, paper_cash: 0 } : {}) });
      store.event(owner, "start", acct.mode + " " + acct.market);
      return [200, { ok: true }];
    }
    if (method === "POST" && path === "/params") {
      store.set(owner, { params: clampParams({ ...acct.params, ...body.params }) });
      store.event(owner, "params", JSON.stringify(clampParams({ ...acct.params, ...body.params })));
      return [200, { ok: true }];
    }
    if (method === "POST" && (path === "/pause" || path === "/stop")) {
      const reason = path === "/pause" ? "paused by you" : "stopped by you";
      if (["active", "degraded"].includes(acct.status)) store.set(owner, { status: "stopping", reason });
      else if (acct.status !== "stopping") store.set(owner, { status: "stopped", reason });
      return [200, { ok: true }];
    }
    return [404, { error: "not found" }];
  }

  /** return fee SOL from rotated delegate keys to their owners */
  async function sweep() {
    for (const r of store.retired()) {
      try {
        const kp = delegateKeypair(r.sealed, r.owner);
        const sent = await venue.sweepSol({ from: kp, to: r.owner });
        store.unretire(r.owner, r.delegate);
        if (sent) store.event(r.owner, "sweep", "returned " + sent.toFixed(4) + " SOL from an old maker key");
      } catch { /* try again next round */ }
    }
  }

  return { tick, handle, stepAccount, sweep, mem };
}

export function authorized(header, secret) {
  if (!secret) return false;
  const a = Buffer.from(String(header || ""));
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function main() {
  const api = process.env.DATA_API_URL;
  const secret = process.env.MAKER_SECRET || "";
  if (!api) { console.error("DATA_API_URL is not set"); process.exit(1); }
  if (secret.length < 16) { console.error("MAKER_SECRET (16+ chars) is not set"); process.exit(1); }
  const store = openStore();
  const venue = createVenue({ api, rpc: (process.env.SOLANA_RPC || "https://api.mainnet-beta.solana.com").split(",")[0].trim(), cuPrice: Number(process.env.MAKER_CU_PRICE || 20_000) });
  const maker = createMaker({ store, venue, live: process.env.MAKER_LIVE === "1" });
  const port = Number(process.env.MAKER_PORT || 8793);
  http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 32_000) req.destroy(); });
    req.on("end", () => {
      const url = new URL(req.url || "/", "http://local");
      const send = (code, out) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(out)); };
      if (url.pathname === "/health") return send(200, { ok: true, live: process.env.MAKER_LIVE === "1" });
      if (!authorized(req.headers["x-maker-secret"], secret)) return send(401, { error: "unauthorized" });
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { /* empty */ }
      if (req.method === "GET") body = Object.fromEntries(url.searchParams);
      const [code, out] = maker.handle(req.method || "GET", url.pathname, body);
      send(code, out);
    });
  }).listen(port, "127.0.0.1", () => console.log("maker service on 127.0.0.1:" + port + (process.env.MAKER_LIVE === "1" ? " (live allowed)" : " (paper only)")));
  setInterval(() => { void maker.tick().catch((e) => console.warn("maker tick", e?.message)); }, Number(process.env.MAKER_TICK_MS || 1500));
  setInterval(() => { void maker.sweep(); }, 600_000);
}

if (import.meta.url === "file://" + process.argv[1]) void main();
