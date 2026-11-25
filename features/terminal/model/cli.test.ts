import test from "node:test";
import assert from "node:assert/strict";
import { parseCommand, parseDuration, type CliCtx } from "./cli.ts";

const ctx: CliCtx = { symbol: "SOL", markets: [
  { symbol: "SOL", mark: 82.5, bid: 82.49, ask: 82.51, tick: 0.01, lotDp: 2, dp: 2 },
  { symbol: "BTC", mark: 73500, bid: 73499, ask: 73501, tick: 1, lotDp: 4, dp: 0 },
  { symbol: "kBONK", mark: 0.0052, bid: 0.00519, ask: 0.00521, tick: 0.00001, lotDp: 0, dp: 5 },
  { symbol: "GOLD", mark: 4020, tick: 0.1, lotDp: 3, dp: 1, postOnly: true },
] };
const cmd = (s: string) => { const r = parseCommand(s, ctx); assert.ok(r.ok, s + " → " + (r.ok ? "" : r.error)); return r; };
const err = (s: string) => { const r = parseCommand(s, ctx); assert.ok(!r.ok, s + " should fail"); return r; };

test("market and limit orders, with the current market as the default", () => {
  assert.deepEqual(cmd("buy 0.5").cmd, { kind: "order", side: "long", symbol: "SOL", size: 0.5, price: null, post: false, reduceOnly: false });
  assert.deepEqual(cmd("SELL 0.01 btc @ 74000").cmd, { kind: "order", side: "short", symbol: "BTC", size: 0.01, price: 74000, post: false, reduceOnly: false });
  assert.deepEqual(cmd("s 1 sol@82.6 post ro").cmd, { kind: "order", side: "short", symbol: "SOL", size: 1, price: 82.6, post: true, reduceOnly: true });
  assert.match(cmd("buy 0.5").text, /Buy 0\.5 SOL at market \(\$41/);
});

test("dollar sizes use the price the order will trade at, rounded to the lot", () => {
  assert.equal((cmd("buy $250 sol").cmd as { size: number }).size, 3.03);
  assert.equal((cmd("buy 250usd sol @ 80").cmd as { size: number }).size, 3.13);
  assert.equal((cmd("sell $7350 btc").cmd as { size: number }).size, 0.1);
});

test("price words: bid, ask, a move from the mark, an offset from the bid, on the tick", () => {
  assert.equal((cmd("buy 1 @ bid").cmd as { price: number }).price, 82.49);
  assert.equal((cmd("sell 1 @ ask+0.05").cmd as { price: number }).price, 82.56);
  assert.equal((cmd("buy 1 @ -1%").cmd as { price: number }).price, 81.68);
  assert.equal((cmd("buy 0.1 btc @ mid").cmd as { price: number }).price, 73500);
});

test("tickers resolve without their prefix and without -PERP", () => {
  assert.equal((cmd("buy 1000 bonk").cmd as { symbol: string }).symbol, "kBONK");
  assert.equal((cmd("go sol-perp").cmd as { symbol: string }).symbol, "SOL");
  assert.deepEqual(cmd("btc").cmd, { kind: "go", symbol: "BTC" });
});

test("the four algos", () => {
  assert.deepEqual(cmd("chase buy 2 sol").cmd, { kind: "chase", side: "long", symbol: "SOL", size: 2, maxMove: 0.01, timeoutMs: 600_000 });
  assert.deepEqual(cmd("chase sell 2 max 0.5% for 3m").cmd, { kind: "chase", side: "short", symbol: "SOL", size: 2, maxMove: 0.005, timeoutMs: 180_000 });
  assert.deepEqual(cmd("twap sell 5 sol 30m x10").cmd, { kind: "twap", side: "short", symbol: "SOL", size: 5, durationMs: 1_800_000, slices: 10 });
  assert.deepEqual(cmd("scale buy 10 sol 80-82 x8").cmd, { kind: "scale", side: "long", symbol: "SOL", size: 10, from: 80, to: 82, count: 8 });
  assert.deepEqual(cmd("swarm buy 10 sol 81-82 20m x15").cmd, { kind: "swarm", side: "long", symbol: "SOL", size: 10, from: 81, to: 82, durationMs: 1_200_000, count: 15 });
  assert.match(cmd("chase buy 2 sol").text, /maker at the bid/);
});

test("position and order commands", () => {
  assert.deepEqual(cmd("close").cmd, { kind: "close", symbol: "SOL", fraction: 1 });
  assert.deepEqual(cmd("close btc 50%").cmd, { kind: "close", symbol: "BTC", fraction: 0.5 });
  assert.deepEqual(cmd("flip").cmd, { kind: "flip", symbol: "SOL" });
  assert.deepEqual(cmd("cancel all").cmd, { kind: "cancel", symbol: null });
  assert.deepEqual(cmd("cancel btc").cmd, { kind: "cancel", symbol: "BTC" });
  assert.deepEqual(cmd("tp 90").cmd, { kind: "exit", which: "tp", symbol: "SOL", price: 90 });
  assert.deepEqual(cmd("sl -4%").cmd, { kind: "exit", which: "sl", symbol: "SOL", price: 79.2 });
  assert.deepEqual(cmd("stop 2").cmd, { kind: "stop", which: 2 });
});

test("mistakes are refused with a way forward, never guessed", () => {
  assert.match(err("buy").error, /How much/);
  assert.match(err("buy lots").error, /size/);
  assert.match(err("buy 1 doge").error, /Did not understand|No market/);
  assert.match(err("buy 1 @ nowhere").error, /price/);
  assert.match(err("buy 1 gold @ bid").error, /book is not on screen/);
  assert.match(err("buy 1 gold").error, /only takes limit/);
  assert.match(err("buy 1 post").error, /Post-only needs a price/);
  assert.match(err("twap buy 1").error, /duration/);
  assert.match(err("scale buy 1 sol x5").error, /range/);
  assert.match(err("launch missiles").error, /Unknown command/);
  assert.ok(err("buy 0.001 sol").error.includes("smallest"));
  assert.equal(parseDuration("90s"), 90_000); assert.equal(parseDuration("2h"), 7_200_000); assert.equal(parseDuration("soon"), null);
});
