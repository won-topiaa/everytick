import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FORGET_MS, closeStore, forget, keep, recordOf, storeState, tradeFrom } from "./store.ts";
import type { Trade } from "../model/pnl.ts";

const dir = mkdtempSync(join(tmpdir(), "wallet-store-"));
const at = (name: string) => { closeStore(); process.env.WALLET_DB = join(dir, name); };
const trade = (sig: string, time: number): Trade => ({ sig, time, mint: "MINT", side: "buy", amount: 10, quote: "SOL", quoteAmount: 1, usd: 150 });

test("a wallet never looked up has no record; what a look read is there on the next, across a restart", () => {
  at("a.sqlite");
  assert.equal(recordOf("W1"), null);
  assert.equal(keep("W1", "s3", true, [{ sig: "s1", time: 100, trade: trade("s1", 100) }, { sig: "s2", time: 200, trade: null }, { sig: "s3", time: 300, trade: trade("s3", 300) }]), true);
  closeStore(); process.env.WALLET_DB = join(dir, "a.sqlite");   // the process restarted
  const r = recordOf("W1")!;
  assert.equal(r.newest, "s3"); assert.equal(r.more, true);
  assert.deepEqual(r.rows.map((x) => x.sig), ["s3", "s2", "s1"]);
  assert.deepEqual(r.rows[0].trade, trade("s3", 300));
  assert.equal(r.rows[1].trade, null);   // a transaction that was not a trade is remembered as read, so it is not read again
  assert.equal(recordOf("W2"), null);    // one wallet's record is not another's
  assert.deepEqual(storeState(), { ok: true, wallets: 1, transactions: 3 });   // what the health report says of it
});

test("a later look adds to the record and moves where the next one starts; the same transaction is kept once", () => {
  at("b.sqlite");
  keep("W", "s2", false, [{ sig: "s1", time: 100, trade: null }, { sig: "s2", time: 200, trade: trade("s2", 200) }]);
  keep("W", "s4", false, [{ sig: "s2", time: 200, trade: trade("s2", 200) }, { sig: "s4", time: 400, trade: trade("s4", 400) }]);
  const r = recordOf("W")!;
  assert.equal(r.newest, "s4");
  assert.deepEqual(r.rows.map((x) => x.sig), ["s4", "s2", "s1"]);
});

test("the record keeps a wallet's newest transactions; the oldest fall off the end", () => {
  at("c.sqlite");
  keep("W", "s5", false, [1, 2, 3, 4, 5].map((n) => ({ sig: "s" + n, time: n * 100, trade: null })), Date.now(), 3);
  assert.deepEqual(recordOf("W")!.rows.map((x) => x.sig), ["s5", "s4", "s3"]);
});

test("a wallet nobody has looked at for ninety days is forgotten, the others are not", () => {
  at("d.sqlite");
  const now = 2_000_000_000_000;
  keep("OLD", "s1", false, [{ sig: "s1", time: 1, trade: null }], now - FORGET_MS - 1000);
  keep("NEW", "s2", false, [{ sig: "s2", time: 2, trade: null }], now - 1000);
  assert.equal(forget(now), 1);
  assert.equal(recordOf("OLD", now), null);
  assert.equal(recordOf("NEW", now)!.rows.length, 1);
});

test("a record written in an older shape is dropped, not misread", () => {
  at("e.sqlite");
  keep("W", "s1", false, [{ sig: "s1", time: 1, trade: null }]);
  closeStore();
  const raw = new DatabaseSync(join(dir, "e.sqlite")); raw.exec("PRAGMA user_version = 0"); raw.close();
  process.env.WALLET_DB = join(dir, "e.sqlite");
  assert.equal(recordOf("W"), null);
});

test("a row that does not read as a trade counts as not one", () => {
  assert.equal(tradeFrom(null), null);
  assert.equal(tradeFrom("{"), null);
  assert.equal(tradeFrom(JSON.stringify({ sig: "s", mint: "M", side: "hold", time: 1, amount: 1, quote: "SOL", quoteAmount: 1, usd: 1 })), null);
  assert.deepEqual(tradeFrom(JSON.stringify(trade("s", 1))), trade("s", 1));
  assert.deepEqual(tradeFrom(JSON.stringify({ ...trade("s", 1), usd: null })), { ...trade("s", 1), usd: null });
});

test("a file that cannot be opened stops nothing: there is no record, and nothing throws", () => {
  closeStore();
  writeFileSync(join(dir, "blocker"), "x");
  process.env.WALLET_DB = join(dir, "blocker", "under-a-file", "w.sqlite");
  const quiet = console.error; console.error = () => undefined;
  try {
    assert.equal(recordOf("W"), null);
    assert.equal(keep("W", "s1", false, [{ sig: "s1", time: 1, trade: null }]), false);
    assert.deepEqual(storeState(), { ok: false, wallets: 0, transactions: 0 });
  } finally { console.error = quiet; closeStore(); }
});
