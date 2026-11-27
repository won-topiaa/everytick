import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tuneSqlite } from "../../../lib/server/sqlite-tuning.ts";
import { applyBoost, crossWalletWash, isFinal, referrerShare, scoreFills, scoreQuotes, weekEpoch, type Credit, type Fill, type QuoteSample, type Weights } from "./score.ts";
import { createHash, randomBytes } from "node:crypto";

const DEFAULT_DB = "/opt/everytick-terminal/data/points.sqlite";

let cached: DatabaseSync | null = null;
let cachedPath = "";

const sessionCache = new Map<string, { pubkey: string | null; expires: number; at: number }>();
const leaderboardCache = new Map<number, { rows: { pubkey: string; points: number }[]; at: number }>();
const totalsCache = new Map<string, { value: ReturnType<typeof computeTotals>; at: number }>();
const referrerCache = new Map<string, { value: string | null; at: number }>();

function clearPointsCaches(pubkey?: string) {
  leaderboardCache.clear();
  if (pubkey) {
    totalsCache.delete(pubkey);
    for (const k of referrerCache.keys()) if (k.startsWith(pubkey + "|")) referrerCache.delete(k);
  } else {
    sessionCache.clear();
    totalsCache.clear();
    referrerCache.clear();
  }
}

export function db() {
  const path = process.env.POINTS_DB || DEFAULT_DB;
  if (cached && cachedPath === path) return cached;
  mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(path);
  tuneSqlite(database, { cacheKb: 16000 });
  database.exec(`
    CREATE TABLE IF NOT EXISTS wallets (
      pubkey TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      referred_by TEXT,
      code TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS nonces (
      nonce TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS nonces_expiry ON nonces(expires_at);
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      pubkey TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ledger (
      id TEXT PRIMARY KEY,
      pubkey TEXT NOT NULL,
      epoch TEXT NOT NULL,
      kind TEXT NOT NULL,
      points REAL NOT NULL,
      usd REAL NOT NULL,
      market TEXT,
      fill_id TEXT,
      source_wallet TEXT,
      note TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ledger_wallet ON ledger(pubkey, epoch);
    CREATE TABLE IF NOT EXISTS fills (
      pubkey TEXT NOT NULL,
      id TEXT NOT NULL,
      signature TEXT NOT NULL,
      market TEXT NOT NULL,
      price REAL NOT NULL,
      base_delta REAL NOT NULL,
      base_after REAL NOT NULL,
      liquidity TEXT NOT NULL,
      trade_type TEXT NOT NULL,
      time INTEGER NOT NULL,
      subaccount INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (pubkey, id)
    );
    CREATE INDEX IF NOT EXISTS fills_sig ON fills(signature);
    CREATE TABLE IF NOT EXISTS quote_samples (
      pubkey TEXT NOT NULL,
      market TEXT NOT NULL,
      minute INTEGER NOT NULL,
      mark REAL NOT NULL,
      bid_px REAL,
      ask_px REAL,
      bid_usd REAL NOT NULL,
      ask_usd REAL NOT NULL,
      PRIMARY KEY (pubkey, market, minute)
    );
  `);
  // columns added after the first release
  const has = (table: string, col: string) => (database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col);
  if (!has("fills", "subaccount")) database.exec("ALTER TABLE fills ADD COLUMN subaccount INTEGER NOT NULL DEFAULT 0");
  if (!has("wallets", "bound_at")) database.exec("ALTER TABLE wallets ADD COLUMN bound_at INTEGER");
  database.exec(`CREATE TABLE IF NOT EXISTS ref_payouts (
    signature TEXT PRIMARY KEY, referrer TEXT NOT NULL, trader TEXT NOT NULL, lamports INTEGER NOT NULL, time INTEGER NOT NULL
  ); CREATE INDEX IF NOT EXISTS ref_payouts_ref ON ref_payouts(referrer);`);
  cached = database;
  cachedPath = path;
  return database;
}

export function resetDbForTests() {
  cached = null;
  cachedPath = "";
  clearPointsCaches();
}

export function loadWeights(): Weights {
  const file = process.env.POINTS_CONFIG || join(process.cwd(), "points.config.json");
  return JSON.parse(readFileSync(file, "utf8")) as Weights;
}

function challengeKey(wallet: string, nonce: string, issuedAt: string): string {
  return createHash("sha256").update(JSON.stringify([wallet, nonce, issuedAt])).digest("hex");
}

export function issueNonce(wallet: string, now = Date.now()) {
  const nonce = randomBytes(16).toString("hex");
  const issuedAt = new Date(now).toISOString();
  const seconds = Math.floor(now / 1000);
  const database = db();
  database.prepare("DELETE FROM nonces WHERE expires_at < ?").run(seconds);
  database.prepare("INSERT INTO nonces (nonce, expires_at) VALUES (?, ?)").run(challengeKey(wallet, nonce, issuedAt), seconds + 300);
  return { nonce, issuedAt };
}

export function takeNonce(wallet: string, nonce: string, issuedAt: string, now = Date.now()) {
  if (!/^[0-9a-f]{32}$/.test(nonce)) return false;
  // Raw 32-character entries can exist for five minutes during a rolling release.
  const consumed = db().prepare("DELETE FROM nonces WHERE nonce IN (?, ?) AND expires_at >= ?")
    .run(challengeKey(wallet, nonce, issuedAt), nonce, Math.floor(now / 1000));
  return consumed.changes === 1;
}

export function ensureWallet(pubkey: string) {
  const now = Math.floor(Date.now() / 1000);
  db().prepare("INSERT INTO wallets (pubkey, created_at) VALUES (?, ?) ON CONFLICT(pubkey) DO NOTHING").run(pubkey, now);
  return db().prepare("SELECT pubkey, created_at, referred_by, code, bound_at FROM wallets WHERE pubkey = ?").get(pubkey) as {
    pubkey: string; created_at: number; referred_by: string | null; code: string | null; bound_at: number | null;
  };
}

export function bindReferral(pubkey: string, code: string) {
  const wallet = ensureWallet(pubkey);
  if (wallet.referred_by) return { ok: false, reason: "already" as const };
  const owner = db().prepare("SELECT pubkey FROM wallets WHERE code = ?").get(code) as { pubkey: string } | undefined;
  if (!owner) return { ok: false, reason: "unknown" as const };
  if (owner.pubkey === pubkey) return { ok: false, reason: "self" as const };
  const changed = db().prepare("UPDATE wallets SET referred_by = ?, bound_at = ? WHERE pubkey = ? AND referred_by IS NULL").run(owner.pubkey, Math.floor(Date.now() / 1000), pubkey);
  if (Number(changed.changes) === 1) clearPointsCaches(pubkey);
  return { ok: Number(changed.changes) === 1, reason: Number(changed.changes) === 1 ? "bound" as const : "already" as const };
}

export function claimCode(pubkey: string, requested: string) {
  const code = requested.trim().toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16);
  if (code.length < 3) return { ok: false, message: "Use 3 to 16 letters or numbers." };
  const wallet = ensureWallet(pubkey);
  if (wallet.code) return { ok: true, code: wallet.code };
  try {
    db().prepare("UPDATE wallets SET code = ? WHERE pubkey = ? AND code IS NULL").run(code, pubkey);
  } catch {
    return { ok: false, message: "That name is taken." };
  }
  return { ok: true, code };
}

export function openSession(pubkey: string) {
  ensureWallet(pubkey);
  const token = randomBytes(32).toString("hex");
  const expires = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
  db().prepare("INSERT INTO sessions (token, pubkey, expires_at) VALUES (?, ?, ?)").run(token, pubkey, expires);
  if (sessionCache.size > 4000) sessionCache.clear();
  sessionCache.set(token, { pubkey, expires, at: Date.now() });
  return { token, expires };
}

export function sessionWallet(token: string) {
  const nowMs = Date.now();
  const now = Math.floor(nowMs / 1000);
  const hit = sessionCache.get(token);
  if (hit && nowMs - hit.at < 30_000) {
    if (!hit.pubkey || hit.expires < now) return null;
    return hit.pubkey;
  }
  const row = db().prepare("SELECT pubkey, expires_at FROM sessions WHERE token = ?").get(token) as { pubkey: string; expires_at: number } | undefined;
  const pubkey = !row || row.expires_at < now ? null : row.pubkey;
  if (sessionCache.size > 4000) sessionCache.clear();
  sessionCache.set(token, { pubkey, expires: row?.expires_at ?? 0, at: nowMs });
  return pubkey;
}

function api() {
  const url = process.env.DATA_API_URL?.replace(/\/$/, "");
  if (!url) throw new Error("DATA_API_URL is not set");
  return url;
}

/** Newest first; stops at the first page whose fills are all already stored. */
export async function fetchFills(authority: string, maxPages = 50, known: (id: string) => boolean = () => false): Promise<Fill[]> {
  const out: Fill[] = [];
  let cursor = "";
  for (let page = 0; page < maxPages; page++) {
    const { egressFetch } = await import("../../../lib/server/egress");
    const url = api() + "/v1/trader/" + encodeURIComponent(authority) + "/trades-history?limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
    const response = await egressFetch(url, { lane: "bg", timeoutMs: 10_000 });
    if (response.status === 404) return out;
    if (!response.ok) throw new Error("Could not read trade history.");
    const body = await response.json();
    for (const row of body.data || []) {
      const price = Number(row.price);
      const baseDelta = Number(row.baseLotsDelta);
      const baseAfter = Number(row.baseLotsAfter);
      const time = Math.floor(Date.parse(String(row.timestamp)) / 1000);
      if (!row.fillId || !Number.isFinite(price) || !Number.isFinite(baseDelta) || !Number.isFinite(time)) continue;
      out.push({
        id: String(row.fillId),
        time,
        market: String(row.marketSymbol || ""),
        price,
        baseDelta,
        baseAfter: Number.isFinite(baseAfter) ? baseAfter : 0,
        liquidity: row.liquidity === "maker" ? "maker" : "taker",
        tradeType: String(row.tradeType || ""),
        signature: String(row.signature || row.fillId),
        subaccount: Number(row.subaccountIndex) || 0,
      });
    }
    const rows = body.data || [];
    if (rows.length && rows.every((row: any) => row.fillId && known(String(row.fillId)))) break;
    if (!body.hasMore || !body.nextCursor) break;
    cursor = String(body.nextCursor);
  }
  return out;
}

function storeFills(pubkey: string, fills: Fill[]) {
  if (!fills.length) return;
  const database = db();
  const put = database.prepare(`INSERT INTO fills (pubkey, id, signature, market, price, base_delta, base_after, liquidity, trade_type, time, subaccount)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(pubkey, id) DO NOTHING`);
  database.exec("BEGIN");
  try {
    for (const f of fills) put.run(pubkey, f.id, f.signature, f.market, f.price, f.baseDelta, f.baseAfter, f.liquidity, f.tradeType, f.time, f.subaccount ?? 0);
    database.exec("COMMIT");
  } catch (e) {
    database.exec("ROLLBACK");
    throw e;
  }
}

function walletFills(pubkey: string): Fill[] {
  return (db().prepare("SELECT id, signature, market, price, base_delta, base_after, liquidity, trade_type, time, subaccount FROM fills WHERE pubkey = ?").all(pubkey) as any[]).map(rowToFill);
}

function rowToFill(r: any): Fill {
  return { id: r.id, signature: r.signature, market: r.market, price: r.price, baseDelta: r.base_delta, baseAfter: r.base_after, liquidity: r.liquidity, tradeType: r.trade_type, time: r.time, subaccount: r.subaccount ?? 0 };
}

/** Other registered wallets' fills that share a transaction with any of these fills. */
function peersOf(pubkey: string, fills: Fill[]) {
  const sigs = [...new Set(fills.map((f) => f.signature))];
  const out: { pubkey: string; fill: Fill }[] = [];
  for (let i = 0; i < sigs.length; i += 400) {
    const part = sigs.slice(i, i + 400);
    const rows = db().prepare(`SELECT pubkey, id, signature, market, price, base_delta, base_after, liquidity, trade_type, time, subaccount FROM fills
      WHERE pubkey != ? AND signature IN (${part.map(() => "?").join(",")})`).all(pubkey, ...part) as any[];
    for (const r of rows) out.push({ pubkey: r.pubkey, fill: rowToFill(r) });
  }
  return out;
}

export function recordQuoteSamples(pubkey: string, samples: QuoteSample[]) {
  if (!samples.length) return;
  const database = db();
  const put = database.prepare(`INSERT INTO quote_samples (pubkey, market, minute, mark, bid_px, ask_px, bid_usd, ask_usd)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(pubkey, market, minute) DO NOTHING`);
  database.exec("BEGIN");
  try {
    for (const s of samples) put.run(pubkey, s.market, Math.floor(s.time / 60) * 60, s.mark, s.bidPx, s.askPx, s.bidUsd, s.askUsd);
    database.exec("COMMIT");
  } catch (e) {
    database.exec("ROLLBACK");
    throw e;
  }
}

function quoteSamples(pubkey: string): QuoteSample[] {
  return (db().prepare("SELECT market, minute, mark, bid_px, ask_px, bid_usd, ask_usd FROM quote_samples WHERE pubkey = ?").all(pubkey) as any[])
    .map((r) => ({ time: r.minute, market: r.market, mark: r.mark, bidPx: r.bid_px, askPx: r.ask_px, bidUsd: r.bid_usd, askUsd: r.ask_usd }));
}

const NOTE: Record<Credit["kind"], string> = { trade: "Trade", hold: "Position held", quote: "Quoted both sides" };

/**
 * Score a wallet from everything stored for it and write the ledger.
 * Credits in weeks that are not final are rewritten to their current value (so a later round trip or a
 * wash found on another wallet's sync takes points back); final weeks never change.
 */
export function recordCredits(pubkey: string, joinedAt: number, referredBy: string | null, boundAt: number | null = null) {
  return async function write(fills: Fill[], now = Math.floor(Date.now() / 1000)) {
    const weights = loadWeights();
    storeFills(pubkey, fills);
    const all = walletFills(pubkey);
    const wash = crossWalletWash(all, peersOf(pubkey, all));
    const credits = [...scoreFills(all, weights, now, wash.mine), ...scoreQuotes(quoteSamples(pubkey), weights)];
    const database = db();
    const upsert = database.prepare(`INSERT INTO ledger (id, pubkey, epoch, kind, points, usd, market, fill_id, source_wallet, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET points = excluded.points, usd = excluded.usd`);
    const epochOf = database.prepare("SELECT epoch FROM ledger WHERE id = ?");
    const zero = database.prepare("UPDATE ledger SET points = 0 WHERE id = ?");
    let added = 0;
    const live = new Set<string>();
    database.exec("BEGIN");
    try {
      for (const credit of credits) {
        const epoch = weekEpoch(credit.time);
        if (isFinal(epoch, now)) continue;
        const id = credit.id + ":" + pubkey;
        live.add(id);
        // a referral counts from the moment it was bound, never backwards
        const referred = !!referredBy && (boundAt == null || credit.time >= boundAt);
        const points = referred ? applyBoost(credit.points, joinedAt, credit.time, weights) : credit.points;
        const had = epochOf.get(id);
        if (!had && !(points > 0)) continue;
        upsert.run(id, pubkey, epoch, credit.kind, points, credit.usd, credit.market, credit.id, null, NOTE[credit.kind], now);
        if (!had) added += 1;
        if (referred) {
          upsert.run("ref:" + credit.id + ":" + pubkey, referredBy, epoch, "referral", referrerShare(points, weights), credit.usd, credit.market, credit.id, pubkey, "From a referred trader", now);
        }
      }
      // credits that no longer stand (washed, netted by a later round trip) in weeks that are still open
      const open = database.prepare("SELECT id, epoch FROM ledger WHERE pubkey = ? AND kind IN ('trade', 'hold', 'quote') AND points != 0").all(pubkey) as { id: string; epoch: string }[];
      for (const row of open) {
        if (live.has(row.id) || isFinal(row.epoch, now)) continue;
        zero.run(row.id);
        const fillId = row.id.slice(0, row.id.length - pubkey.length - 1);
        zero.run("ref:" + fillId + ":" + pubkey);
      }
      // the other side of a cross-wallet trade loses it too, without waiting for that wallet's next sync
      for (const t of wash.theirs) {
        for (const id of ["trade:" + t.id + ":" + t.pubkey, "ref:trade:" + t.id + ":" + t.pubkey]) {
          const row = epochOf.get(id) as { epoch: string } | undefined;
          if (row && !isFinal(row.epoch, now)) zero.run(id);
        }
      }
      database.exec("COMMIT");
    } catch (e) {
      database.exec("ROLLBACK");
      throw e;
    }
    clearPointsCaches(pubkey);
    if (referredBy) totalsCache.delete(referredBy);
    for (const t of wash.theirs) totalsCache.delete(t.pubkey);
    return { added, weights, washed: wash.mine.size };
  };
}

export async function syncWallet(pubkey: string) {
  const wallet = ensureWallet(pubkey);
  const has = db().prepare("SELECT 1 FROM fills WHERE pubkey = ? AND id = ?");
  const fills = await fetchFills(pubkey, 50, (id) => !!has.get(pubkey, id));
  const write = recordCredits(pubkey, wallet.created_at, wallet.referred_by, wallet.bound_at);
  const result = await write(fills);
  return { ...result, wallet: ensureWallet(pubkey) };
}

/**
 * Sync every registered wallet, two at a time. Runs on a schedule so no wallet can wait out the
 * cross-wallet check by not visiting until a week is final.
 */
export async function syncAll(limit = 2) {
  const wallets = (db().prepare("SELECT pubkey FROM wallets ORDER BY created_at").all() as { pubkey: string }[]).map((w) => w.pubkey);
  let i = 0;
  let failed = 0;
  const worker = async () => {
    while (i < wallets.length) {
      const pubkey = wallets[i++];
      try { await syncWallet(pubkey); } catch { failed += 1; }
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return { wallets: wallets.length, failed };
}

function computeTotals(pubkey: string) {
  const epoch = weekEpoch(Math.floor(Date.now() / 1000));
  const total = (db().prepare("SELECT COALESCE(SUM(points), 0) AS points FROM ledger WHERE pubkey = ?").get(pubkey) as { points: number }).points;
  const current = (db().prepare("SELECT COALESCE(SUM(points), 0) AS points FROM ledger WHERE pubkey = ? AND epoch = ?").get(pubkey, epoch) as { points: number }).points;
  const ahead = (db().prepare("SELECT COUNT(*) AS n FROM (SELECT pubkey, SUM(points) AS points FROM ledger GROUP BY pubkey) WHERE points > ?").get(total) as { n: number }).n;
  const history = db().prepare("SELECT epoch, kind, points, usd, market, note, created_at FROM ledger WHERE pubkey = ? ORDER BY created_at DESC LIMIT 40").all(pubkey);
  return { total, epoch, current, rank: total > 0 ? ahead + 1 : null, history };
}

export function totals(pubkey: string) {
  const now = Date.now();
  const hit = totalsCache.get(pubkey);
  if (hit && now - hit.at < 10_000) return hit.value;
  const value = computeTotals(pubkey);
  if (totalsCache.size > 500) totalsCache.clear();
  totalsCache.set(pubkey, { value, at: now });
  return value;
}

export function leaderboard(limit = 50) {
  const now = Date.now();
  const hit = leaderboardCache.get(limit);
  if (hit && now - hit.at < 15_000) return hit.rows;
  const rows = db().prepare(`SELECT pubkey, SUM(points) AS points FROM ledger GROUP BY pubkey HAVING points > 0 ORDER BY points DESC LIMIT ?`).all(limit) as { pubkey: string; points: number }[];
  if (leaderboardCache.size > 16) leaderboardCache.clear();
  leaderboardCache.set(limit, { rows, at: now });
  return rows;
}

/**
 * Who earns the fee share on this trader's swaps: the referrer bound to the wallet (signed in once with a
 * referral cookie), otherwise the owner of the referral code on this request. Never the trader themself.
 */
export function referrerFor(trader: string, cookieCode: string): string | null {
  const norm = cookieCode ? cookieCode.toLowerCase() : "";
  const key = trader + "|" + norm;
  const now = Date.now();
  const hit = referrerCache.get(key);
  if (hit && now - hit.at < 60_000) return hit.value;
  const row = db().prepare("SELECT referred_by FROM wallets WHERE pubkey = ?").get(trader) as { referred_by: string | null } | undefined;
  let ref = row?.referred_by || null;
  if (!ref && norm) ref = (db().prepare("SELECT pubkey FROM wallets WHERE code = ?").get(norm) as { pubkey: string } | undefined)?.pubkey || null;
  const value = ref && ref !== trader ? ref : null;
  if (referrerCache.size > 2000) referrerCache.clear();
  referrerCache.set(key, { value, at: now });
  return value;
}
export function isReferrer(pubkey: string) { return !!db().prepare("SELECT 1 FROM wallets WHERE pubkey = ? AND code IS NOT NULL").get(pubkey); }
export function recordPayout(signature: string, referrer: string, trader: string, lamports: number) {
  db().prepare("INSERT INTO ref_payouts (signature, referrer, trader, lamports, time) VALUES (?, ?, ?, ?, ?) ON CONFLICT(signature) DO NOTHING").run(signature, referrer, trader, lamports, Math.floor(Date.now() / 1000));
}
export function payoutsView(pubkey: string) {
  const sum = db().prepare("SELECT COALESCE(SUM(lamports), 0) AS lamports, COUNT(*) AS n, COUNT(DISTINCT trader) AS traders FROM ref_payouts WHERE referrer = ?").get(pubkey) as { lamports: number; n: number; traders: number };
  const recent = db().prepare("SELECT signature, trader, lamports, time FROM ref_payouts WHERE referrer = ? ORDER BY time DESC LIMIT 20").all(pubkey) as { signature: string; trader: string; lamports: number; time: number }[];
  return { sol: sum.lamports / 1e9, swaps: sum.n, traders: sum.traders, recent };
}

export function referralView(pubkey: string) {
  const wallet = ensureWallet(pubkey);
  const traders = db().prepare("SELECT pubkey, created_at FROM wallets WHERE referred_by = ? ORDER BY created_at").all(pubkey) as { pubkey: string; created_at: number }[];
  const earned = (db().prepare("SELECT COALESCE(SUM(points), 0) AS points FROM ledger WHERE pubkey = ? AND kind = 'referral'").get(pubkey) as { points: number }).points;
  const rows = traders.map((trader) => {
    const points = (db().prepare("SELECT COALESCE(SUM(points), 0) AS points FROM ledger WHERE pubkey = ? AND kind = 'referral' AND source_wallet = ?").get(pubkey, trader.pubkey) as { points: number }).points;
    return { wallet: trader.pubkey, since: trader.created_at, points };
  });
  return { code: wallet.code, earned, traders: rows };
}

export function exportLedger() {
  return db().prepare("SELECT id, pubkey, epoch, kind, points, usd, market, fill_id, source_wallet, note, created_at FROM ledger ORDER BY created_at, id").all();
}
