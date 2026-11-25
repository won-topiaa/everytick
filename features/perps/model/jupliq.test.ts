import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountStream, jupLiquidation, readCumulativeRate, readJupPosition } from "./jupliq.ts";

// open positions read from the chain on 18 Nov 2026, each with the liquidation price Jupiter's own API reported then
const SOL_NOW = 1083428084n, BTC_NOW = 906823328n, USDC_NOW = 253258854n;
const cases = [
  { side: "long", price: 127.088018, sizeUsd: 3559185.720945, collateralUsd: 2066276.644897, interestSnapshot: 1082632316n, now: SOL_NOW, theirs: 53.87, borrow: 2834.49, tol: 0.003 },
  { side: "long", price: 62576.087082, sizeUsd: 1797094.061, collateralUsd: 23161.24471, interestSnapshot: 905898416n, now: BTC_NOW, theirs: 61996.46, borrow: 1662.91, tol: 0.0003 },
  { side: "short", price: 122.981094, sizeUsd: 469197.255885, collateralUsd: 19199.057324, interestSnapshot: 252736512n, now: USDC_NOW, theirs: 127.6, borrow: 245.1, tol: 0.0003 },
  { side: "short", price: 72.905902, sizeUsd: 434038.684169, collateralUsd: 2795.170687, interestSnapshot: 253236303n, now: USDC_NOW, theirs: 73.17, borrow: 9.81, tol: 0.0003 },
] as const;

test("the liquidation price worked out from the account agrees with the one Jupiter reports", () => {
  for (const c of cases) {
    const { liq, borrowUsd } = jupLiquidation(c, c.now);
    assert.ok(liq != null && Math.abs(liq / c.theirs - 1) < c.tol, c.side + " " + liq + " against " + c.theirs);
    assert.ok(Math.abs(borrowUsd - c.borrow) < Math.max(0.5, c.borrow * 0.002), borrowUsd + " against " + c.borrow);
  }
  // without the custody's rate the borrow is nothing and a long's price sits a little lower (further from the mark)
  assert.ok(jupLiquidation(cases[1], null).liq! < jupLiquidation(cases[1], BTC_NOW).liq!);
  assert.equal(jupLiquidation({ ...cases[0], sizeUsd: 0 }, SOL_NOW).liq, null);
  assert.equal(jupLiquidation({ ...cases[0], side: null }, SOL_NOW).liq, null);
});

test("a position past its margin is liquidated on the wrong side of its entry", () => {
  const p = { side: "long" as const, price: 100, sizeUsd: 10_000, collateralUsd: 10, interestSnapshot: 0n };
  assert.ok(jupLiquidation(p, 0n).liq! > 100);
  assert.ok(jupLiquidation({ ...p, side: "short" }, 0n).liq! < 100);
});

test("an account's bytes are read at the program's offsets", () => {
  const d = new Uint8Array(216);
  const put = (o: number, v: bigint, n = 8) => { for (let i = 0; i < n; i++) d[o + i] = Number((v >> BigInt(8 * i)) & 0xffn); };
  d.fill(7, 8, 40); d.fill(9, 72, 104); d.fill(5, 104, 136);
  put(136, 1794000000n); put(144, 1794754944n); d[152] = 2; put(153, 122981094n); put(161, 469197255885n); put(169, 19199057324n); put(185, 252736512n, 16);
  const p = readJupPosition(d)!;
  assert.equal(p.side, "short"); assert.equal(p.price, 122.981094); assert.equal(p.sizeUsd, 469197.255885); assert.equal(p.collateralUsd, 19199.057324);
  assert.equal(p.interestSnapshot, 252736512n); assert.equal(p.updateTime, 1794754944); assert.equal(p.owner[0], 7); assert.equal(p.custody[31], 9); assert.equal(p.collateralCustody[0], 5);
  assert.equal(readJupPosition(d.subarray(0, 100)), null);
  const c = new Uint8Array(2000); for (let i = 0; i < 16; i++) c[262 + i] = Number((1083428084n >> BigInt(8 * i)) & 0xffn);
  assert.equal(readCumulativeRate(c), 1083428084n); assert.equal(readCumulativeRate(c.subarray(0, 200)), null);
});

test("a node's long answer is read as it arrives, whichever way an account's fields are ordered and wherever it is cut", () => {
  const a = '{"jsonrpc":"2.0","result":[{"pubkey":"113vhF8Dtx5euGzzkaLxJFhd65jzBAyAfD1goMWanEn","account":{"lamports":2394240,"data":["AQIDBAUGBwg=","base64"],"owner":"PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu","executable":false,"rentEpoch":0,"space":216}},';
  const b = '{"account":{"data":["","base64"],"owner":"PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu","lamports":1},"pubkey":"DoS9e4UZ3ByriQaVh18YjrqpXdaf6BqqHwdRASuyywFd"}],"id":1}';
  const whole = a + b, want = [{ pubkey: "113vhF8Dtx5euGzzkaLxJFhd65jzBAyAfD1goMWanEn", data: "AQIDBAUGBwg=" }, { pubkey: "DoS9e4UZ3ByriQaVh18YjrqpXdaf6BqqHwdRASuyywFd", data: "" }];
  for (const size of [whole.length, 97, 31, 7]) {
    const s = new AccountStream(), got: { pubkey: string; data: string }[] = [];
    for (let i = 0; i < whole.length; i += size) got.push(...s.push(whole.slice(i, i + size)));
    assert.deepEqual(got, want, "in pieces of " + size);
  }
});
