import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lpSummary, MAX_ROWS, shapeLp, yieldPct } from "./lp.ts";

// Meteora's answers of 2026-11-11 for two tokens, cut down to the fields read
const load = (name: string): unknown => JSON.parse(readFileSync(new URL("./fixtures/lp/" + name + ".json", import.meta.url), "utf8"));
const ANTHROPIC = "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw", JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const near = (got: number, want: number) => assert.ok(Math.abs(got - want) <= Math.abs(want) * 1e-9, got + " vs " + want);

test("a pre-IPO token's pools, deepest first, with what each paid its providers", () => {
  const b = shapeLp(ANTHROPIC, load("anthropic"), 5);
  assert.equal(b.at, 5);
  assert.equal(b.total, 80);
  assert.equal(b.pools.length, MAX_ROWS);
  const top = b.pools[0];
  assert.deepEqual([top.id, top.name, top.against, top.binStep, top.feePct, top.verified], ["EZyszDEx1LZDt7TsSFV8xdPi49sDKC3mdfv2MVMEQLtU", "ANTHROPIC-SOL", "SOL", 80, 1, true]);
  // the pool's own order of its two tokens, which is the order amounts are given in when providing to it
  assert.deepEqual([top.symbolX, top.symbolY, top.mintY], ["ANTHROPIC", "SOL", "So11111111111111111111111111111111111111112"]);
  assert.ok(b.pools.every((p) => p.mintX !== p.mintY && (p.mintX === b.mint || p.mintY === b.mint)));
  // $344.16 of fees on $108,693 in the pool over a day: 0.317%, the same figure the service calls "apr"
  near(top.dayYield, top.fees24hUsd / top.tvlUsd);
  assert.equal(yieldPct(top.dayYield), "0.32%");
  assert.ok(b.pools.every((p, i) => !i || p.tvlUsd <= b.pools[i - 1].tvlUsd));
  assert.equal(lpSummary(b), "6 Meteora pools take this token with $1,000 or more in them. The deepest, ANTHROPIC-SOL, holds $109K; its providers were paid 0.32% of that in fees over the last day.");
});

test("the search also finds pools that only mention the token: those are left out", () => {
  // JUP's list includes MET-JUP, where JUP is the token priced in: it does hold JUP, so it stays, named for the other side
  const b = shapeLp(JUP, load("jup"));
  assert.ok(b.pools.every((p) => p.name.includes("JUP")));
  assert.equal(b.pools[0].name, "JUP-SOL");
  // a pool of two other tokens that the name search returned
  const stray = { total: 1, data: [{ address: "C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg", name: "JUPITER-CAT", tvl: 9e6, token_x: { address: ANTHROPIC, symbol: "A" }, token_y: { address: ANTHROPIC, symbol: "B" }, fees: { "24h": 1 }, volume: { "24h": 1 }, pool_config: { bin_step: 1, base_fee_pct: 1 } }] };
  assert.deepEqual(shapeLp(JUP, stray).pools, []);
});

test("small, blacklisted, repeated and malformed pools are not rows", () => {
  const pool = (address: string, tvl: unknown, more: object = {}) => ({ address, name: "X-USDC", tvl, token_x: { address: JUP, symbol: "X", is_verified: true }, token_y: { address: ANTHROPIC, symbol: "USDC", is_verified: false }, fees: { "24h": 10 }, volume: { "24h": 1000 }, pool_config: { bin_step: 20, base_fee_pct: 0.2 }, ...more });
  const A = "EZyszDEx1LZDt7TsSFV8xdPi49sDKC3mdfv2MVMEQLtU", B = "C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg", C = "2ZFSKYNY7s5RM1ZBe2D3nNoRtDoe7tTfDpU8aHGe5hzD";
  const b = shapeLp(JUP, { total: 9, data: [pool(A, 999), pool(B, 5000), pool(B, 7000), pool(C, 8000, { is_blacklisted: true }), pool("nope", 9000), pool(A, "big"), null, "x"] });
  assert.deepEqual(b.pools.map((p) => [p.id, p.tvlUsd, p.verified]), [[B, 5000, false]]);
  near(b.pools[0].dayYield, 10 / 5000);
  assert.equal(b.total, 9);
  assert.equal(lpSummary(b), "One Meteora pool takes this token with $1,000 or more in it. It, X-USDC, holds $5.0K; its providers were paid 0.20% of that in fees over the last day.");
});

test("nothing listed, and answers that are not a list", () => {
  for (const raw of [{ total: 0, data: [] }, {}, null, "busy", { data: "none" }]) {
    const b = shapeLp(JUP, raw);
    assert.deepEqual(b.pools, []);
    assert.equal(b.total, 0);
    assert.equal(lpSummary(b), "No Meteora pool holds $1,000 or more of this token.");
  }
});

test("a yield as text", () => {
  assert.deepEqual([0, 0.00001, 0.0001, 0.00317, 0.0123, 0.25].map(yieldPct), ["0%", "<0.01%", "0.01%", "0.32%", "1.2%", "25%"]);
});

import { oneClickPool, SOL_MINT } from "./lp.ts";
test("one click: a SOL pool of size, the one paying most for what it holds", () => {
  const p = (id: string, x: string, y: string, tvl: number, dayYield: number) => ({ id, name: id, against: "", mintX: x, mintY: y, symbolX: "", symbolY: "", binStep: 10, feePct: 0.1, tvlUsd: tvl, volume24hUsd: 1000, fees24hUsd: 1, dayYield, verified: true });
  const pick = oneClickPool([p("small", "T", SOL_MINT, 5_000, 0.9), p("usdc", "T", "U", 1e6, 0.5), p("a", "T", SOL_MINT, 50_000, 0.01), p("b", SOL_MINT, "T", 40_000, 0.02)])!;
  assert.equal(pick.pool.id, "b"); assert.equal(pick.side, "x");
  assert.equal(oneClickPool([p("usdc", "T", "U", 1e6, 0.5)]), null);
});
