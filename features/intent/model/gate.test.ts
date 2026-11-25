import { test } from "node:test";
import assert from "node:assert/strict";
import { spotImpact, tokenGate } from "./gate.ts";
import { parseIntent, tickerOf } from "./parse.ts";

test("a ticker is read from $X, after buy, or an all-caps word; paid-in words are not tickers", () => {
  assert.equal(tickerOf("buy $wif with 100 usdc"), "WIF");
  assert.equal(tickerOf("buy bonk 100 usdc"), "BONK");
  assert.equal(tickerOf("BONK 100 USDC 사줘"), "BONK");
  assert.equal(tickerOf("buy 500 USDC of FARTCOIN"), "FARTCOIN");
  assert.equal(tickerOf("buy some sol"), null);
  const r = parseIntent("buy BONK 100 usdc", ["SOL", "BTC"])!;
  assert.equal(r.token, "BONK"); assert.equal(r.intent.exposure.asset, "BONK"); assert.deepEqual(r.missing, []);
  assert.equal(parseIntent("long SOL 2x 100 usdc", ["SOL"])!.token, undefined);
});

test("the gate: Scout's read in, no bad flag, insiders under a fifth, a pool deep enough", () => {
  const ok = { status: "ready" as const, bad: 0, insidersPct: 5, liquidityUsd: 2e6 };
  assert.equal(tokenGate("BONK", ok, 100), null);
  assert.match(tokenGate("X", { ...ok, status: "working" }, 100)!, /still reading/);
  assert.match(tokenGate("X", { ...ok, bad: 2 }, 100)!, /2 bad signs/);
  assert.match(tokenGate("X", { ...ok, insidersPct: 31 }, 100)!, /hold 31%/);
  assert.match(tokenGate("X", { ...ok, liquidityUsd: 10_000 }, 1000)!, /about 20\.0%/);
  assert.equal(spotImpact(1000, 2e6), 0.001);
});

test("an established token's launch flags are said, not blocking; insiders still block", () => {
  const old = { status: "ready" as const, bad: 1, insidersPct: null, liquidityUsd: 5.7e6, verified: true, createdAt: Date.now() - 400 * 86_400_000 };
  assert.equal(tokenGate("BONK", old, 100), null);
  assert.match(tokenGate("BONK", { ...old, createdAt: Date.now() - 10 * 86_400_000 }, 100)!, /1 bad sign/);
  assert.match(tokenGate("BONK", { ...old, verified: false }, 100)!, /1 bad sign/);
  assert.match(tokenGate("BONK", { ...old, insidersPct: 40 }, 100)!, /hold 40%/);
});
