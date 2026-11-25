import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const dir = mkdtempSync(join(tmpdir(), "everytick-ledger-"));
process.env.POINTS_DB = join(dir, "points.sqlite");
process.env.POINTS_CONFIG = join(dir, "points.config.json");
writeFileSync(process.env.POINTS_CONFIG, JSON.stringify({
  makerPointsPerUsd: 1, takerPointsPerUsd: 0.5, holdPointsPerUsdHour: 0, minHoldUsd: 1e9, dailyVolumeCapUsd: 1e9,
  holdDailyCapPoints: 0, roundTripWindowSec: 90, makerRoundTrips: true,
  quote: { pointsPerUsdMinute: 0.01, fullSpreadBps: 5, maxSpreadBps: 30, minUsdPerSide: 100, maxUsdPerSide: 1000, dailyCapPoints: 1e9 },
  referrerShareBps: 1000, refereeBoostBps: 0, refereeBoostEpochs: 0,
}));

const now = Math.floor(Date.UTC(2026, 10, 8, 12) / 1000);
const f = (id: string, time: number, baseDelta: number, signature: string, liquidity: "maker" | "taker" = "taker") =>
  ({ id, time, market: "SOL", price: 100, baseDelta, baseAfter: 0, liquidity, tradeType: "limit", signature });

test("a trade between two registered wallets is taken back from both, the first one included", async () => {
  const { recordCredits, db, ensureWallet } = await import("./db.ts");
  ensureWallet("A"); ensureWallet("B");
  const t = now - 3600;
  await recordCredits("A", 0, null)([f("a1", t, 1, "SIG", "maker"), f("a2", t + 600, 1, "OTHER")], now);
  const before = (db().prepare("SELECT points FROM ledger WHERE id = 'trade:a1:A'").get() as { points: number }).points;
  assert.equal(before, 100, "A is credited before B shows up");
  const res = await recordCredits("B", 0, null)([f("b1", t, -1, "SIG")], now);
  assert.equal(res.washed, 1);
  const pts = (id: string) => (db().prepare("SELECT points FROM ledger WHERE id = ?").get(id) as { points: number } | undefined)?.points ?? null;
  assert.equal(pts("trade:a1:A"), 0, "A's side is zeroed when B syncs");
  assert.equal(pts("trade:b1:B"), null, "B never earns it");
  assert.equal(pts("trade:a2:A"), 50, "unrelated trades stay");
  await recordCredits("A", 0, null)([], now);
  assert.equal(pts("trade:a1:A"), 0, "and A's next sync agrees");
});

test("a later round trip takes points back while the week is open, not after it is final", async () => {
  const { recordCredits, db } = await import("./db.ts");
  const pts = (id: string) => (db().prepare("SELECT points FROM ledger WHERE id = ?").get(id) as { points: number } | undefined)?.points ?? null;
  const t = now - 7200;
  await recordCredits("C", 0, null)([f("c1", t, 1, "C1")], now);
  assert.equal(pts("trade:c1:C"), 50);
  await recordCredits("C", 0, null)([f("c2", t + 30, -1, "C2")], now);
  assert.equal(pts("trade:c1:C"), 0, "netted by the taker round trip");

  const old = now - 30 * 86400;
  const { db: database } = await import("./db.ts");
  database().prepare(`INSERT INTO ledger (id, pubkey, epoch, kind, points, usd, market, fill_id, source_wallet, note, created_at)
    VALUES ('trade:old:C', 'C', '2026-W41', 'trade', 7, 14, 'SOL', 'trade:old', NULL, 'Trade', ?)`).run(old);
  await recordCredits("C", 0, null)([], now);
  assert.equal(pts("trade:old:C"), 7, "a final week is never rewritten");
});

test("quote samples become credits, once per minute", async () => {
  const { recordCredits, recordQuoteSamples, db } = await import("./db.ts");
  const t = now - 600;
  recordQuoteSamples("Q", [
    { time: t, market: "SOL", mark: 100, bidPx: 99.97, askPx: 100.03, bidUsd: 500, askUsd: 500 },
    { time: t + 5, market: "SOL", mark: 100, bidPx: 99.97, askPx: 100.03, bidUsd: 500, askUsd: 500 },
  ]);
  await recordCredits("Q", 0, null)([], now);
  const rows = db().prepare("SELECT points, kind FROM ledger WHERE pubkey = 'Q'").all() as { points: number; kind: string }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "quote");
  assert.equal(rows[0].points, 5);
});

test("referrers follow the trader's credit up and down", async () => {
  const { recordCredits, db } = await import("./db.ts");
  const pts = (id: string) => (db().prepare("SELECT points FROM ledger WHERE id = ?").get(id) as { points: number } | undefined)?.points ?? null;
  const t = now - 5000;
  await recordCredits("R", 0, "REF")([f("r1", t, 1, "R1")], now);
  assert.equal(pts("ref:trade:r1:R"), 5);
  await recordCredits("R", 0, "REF")([f("r2", t + 10, -1, "R2")], now);
  assert.equal(pts("ref:trade:r1:R"), 0);
});
