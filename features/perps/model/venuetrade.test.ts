import { test } from "node:test";
import assert from "node:assert/strict";
import {
  base58, decodeGmxTokenMap, fromGmxUnitPrice, fromGmxUsd, gmxMarketName, gmxUnitPrice, gmxUsd, parseGmxName, pickGmxPools, readGmxBuilderFactor, readGmxOrder, readGmxPosition,
  refuseBuiltTx, refuseOpen, roughLiq, worstPrice, type GmxPool,
} from "./venuetrade.ts";

const W = "97u89o2Kafqh6StNvrHBUJNvuATAQJZP7FeQCKfuUEy3";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

test("the worst price moves against the trader, whichever way the order goes", () => {
  assert.ok(worstPrice(100, "long", 50, true) > 100);     // buying to open
  assert.ok(worstPrice(100, "short", 50, true) < 100);    // selling to open
  assert.ok(worstPrice(100, "long", 50, false) < 100);    // selling to close a long
  assert.ok(worstPrice(100, "short", 50, false) > 100);   // buying to close a short
  assert.equal(worstPrice(200, "long", 100, true), 202);
});

test("a rough liquidation price sits on the losing side and needs leverage", () => {
  assert.ok(roughLiq(100, "long", 5)! < 100);
  assert.ok(roughLiq(100, "short", 5)! > 100);
  assert.equal(roughLiq(100, "long", 1), null);
  assert.equal(roughLiq(100, "long", 200), null);          // the maintenance margin alone is more than the collateral
});

test("an open request is refused before any venue sees it", () => {
  const m = { maxLeverage: 50, minCollateralUsd: 10, pay: ["USDC" as const] };
  const ok = { wallet: W, side: "long" as const, pay: "USDC" as const, amount: 20, leverage: 5, slippageBps: 50 };
  assert.equal(refuseOpen(ok, m, 20), null);
  assert.match(refuseOpen({ ...ok, wallet: "x" }, m, 20)!, /wallet/i);
  assert.match(refuseOpen(ok, null, 20)!, /not available/);
  assert.match(refuseOpen({ ...ok, pay: "SOL" }, m, 20)!, /USDC/);
  assert.match(refuseOpen({ ...ok, amount: 0 }, m, 0)!, /amount/);
  assert.match(refuseOpen({ ...ok, amount: NaN }, m, null)!, /amount/);
  assert.match(refuseOpen({ ...ok, leverage: 51 }, m, 20)!, /up to 50/);
  assert.match(refuseOpen({ ...ok, leverage: 0.5 }, m, 20)!, /1×/);
  assert.match(refuseOpen({ ...ok, slippageBps: 5000 }, m, 20)!, /Slippage/);
  assert.match(refuseOpen({ ...ok, amount: 5 }, m, 5)!, /\$10/);
  assert.match(refuseOpen({ ...ok, orderType: "limit" }, m, 20)!, /limit price/i);
  assert.equal(refuseOpen({ ...ok, orderType: "limit", limitPrice: 95 }, m, 20), null);
  const microGmx = { maxLeverage: 50, minCollateralUsd: 0.1, pay: ["USDC" as const] };
  assert.equal(refuseOpen({ ...ok, amount: 0.1 }, microGmx, 0.1), null);
  assert.match(refuseOpen({ ...ok, amount: 0.05 }, microGmx, 0.05)!, /\$0\.10/);
});

test("GMX dollars and unit prices round-trip", () => {
  assert.equal(gmxUsd(1), 10n ** 20n);
  assert.equal(fromGmxUsd(gmxUsd(1234.56)), 1234.56);
  assert.equal(fromGmxUsd(-gmxUsd(110.07)), -110.07);
  // SOL has 9 decimals: $83 a coin is 83e11 per lamport in 20-decimal dollars
  assert.equal(gmxUnitPrice(83, 9), 83n * 10n ** 11n);
  for (const [usd, dec] of [[82.7583435, 9], [73639.78, 8], [0.0000028382, 5], [1.16706, 8], [4045.38, 4]] as const) {
    const back = fromGmxUnitPrice(gmxUnitPrice(usd, dec), dec);
    assert.ok(Math.abs(back / usd - 1) < 1e-6, usd + " came back as " + back);
  }
});

test("GMX market names give the symbol and the pool", () => {
  assert.deepEqual(parseGmxName("SOL/USD[WSOL-USDC]"), { symbol: "SOL", long: "WSOL", short: "USDC" });
  assert.deepEqual(parseGmxName("USD/JPY[USDC-USDC]"), { symbol: "USDJPY", long: "USDC", short: "USDC" });
  assert.equal(parseGmxName("GLV [SOL]"), null);
});

test("one pool per symbol: the deepest with USDC on the short side", () => {
  const pool = (name: string, short: string, supply: bigint): GmxPool => ({ name, marketToken: name + supply, long: "L", short, index: "I", address: "A", supply });
  const picked = pickGmxPools([pool("SOL/USD[WSOL-USDC]", USDC, 5n), pool("SOL/USD[USDC-USDC]", USDC, 9n), pool("SOL/USD[WSOL-WSOL]", "WSOL", 99n), pool("ASTER/USD[USDT-USDT]", "USDT", 7n)], USDC);
  assert.equal(picked.size, 1);
  assert.equal(picked.get("SOL")!.supply, 9n);
});

test("base58 matches known addresses", () => {
  assert.equal(base58(new Uint8Array(32)), "11111111111111111111111111111111");
  const usdc = Uint8Array.from(Buffer.from("c6fa7af3bedbad3a3d65f36aabc97431b1bbe4c2d2f6e0e47ca60203452f5d61", "hex"));
  assert.equal(base58(usdc), USDC);
});

test("the token map is read slot by slot", () => {
  const data = new Uint8Array(8 + 8556 + 2 * 328);
  const key = Uint8Array.from(Buffer.from("c6fa7af3bedbad3a3d65f36aabc97431b1bbe4c2d2f6e0e47ca60203452f5d61", "hex"));
  data.set(key, 48); data[48 + 32] = 1;                                 // first slot → config 1
  new DataView(data.buffer).setUint32(48 + 256 * 33, 1, true);          // one token
  const at = 8 + 8556 + 328;
  data.set(Buffer.from("USDC"), at); data[at + 32] = 3; data[at + 33] = 6; data[at + 34] = 4;
  data.fill(0xab, at + 36 + 64, at + 36 + 64 + 32);                     // the Pyth feed is the second of four
  const map = decodeGmxTokenMap(data);
  assert.deepEqual(map.get(USDC), { name: "USDC", synthetic: false, decimals: 6, precision: 4, pyth: "ab".repeat(32) });
  assert.equal(decodeGmxTokenMap(new Uint8Array(100)).size, 0);
});

test("a position account gives side, owner, market and size", () => {
  const d = new Uint8Array(400);
  d[42] = 2; d.fill(7, 56, 88); d.fill(8, 88, 120); d.fill(9, 120, 152);
  d[152 + 64] = 0x10; d[152 + 65] = 0x27;                                // size 10000 (raw)
  const p = readGmxPosition(d)!;
  assert.equal(p.side, "short"); assert.equal(p.sizeUsd, 10000n);
  assert.equal(p.owner, base58(new Uint8Array(32).fill(7)));
  assert.equal(p.collateralToken, base58(new Uint8Array(32).fill(9)));
  d[42] = 0; assert.equal(readGmxPosition(d), null);
  assert.equal(readGmxPosition(new Uint8Array(10)), null);
  const name = new Uint8Array(200); name.set(Buffer.from("BTC/USD[WBTC-USDC]"), 24);
  assert.equal(gmxMarketName(name), "BTC/USD[WBTC-USDC]");
});

test("a builder's advertised factor is read from its user account, and absent means none", () => {
  const d = new Uint8Array(520);
  d[8 + 384] = 1;
  assert.equal(readGmxBuilderFactor(d), 1n);
  assert.equal(readGmxBuilderFactor(new Uint8Array(100)), 0n);
});

test("a transaction someone else built is only passed on when it is the trader's and stays on the venue", () => {
  const perps = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu", gmx = "Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo", sys = "11111111111111111111111111111111";
  assert.equal(refuseBuiltTx("jupiter", W, W, [sys, perps]), null);
  assert.equal(refuseBuiltTx("gmx", W, W, ["ComputeBudget111111111111111111111111111111", gmx]), null);
  assert.match(refuseBuiltTx("jupiter", W, USDC, [perps])!, /not paid by this wallet/);
  assert.match(refuseBuiltTx("jupiter", W, W, [])!, /empty/);
  assert.match(refuseBuiltTx("jupiter", W, W, [perps, gmx])!, /do not expect/);     // another venue's program is not this venue's
  assert.match(refuseBuiltTx("gmx", W, W, [gmx, "Stake11111111111111111111111111111111111111"])!, /do not expect/);
});

test("GMX builder factors: 1 bp is 1e16 at 20 decimals, both ways", async () => {
  const { gmxFactorOfBps, bpsOfGmxFactor } = await import("./venuetrade.ts");
  assert.equal(gmxFactorOfBps(2), 20_000_000_000_000_000n); // 0.02%, the factor simulated on mainnet
  assert.equal(gmxFactorOfBps(0), 0n);
  assert.equal(bpsOfGmxFactor(20_000_000_000_000_000n), 2);
  assert.equal(bpsOfGmxFactor(gmxFactorOfBps(0.5)), 0.5);
});

test("readGmxOrder decodes resting LimitIncrease and StopLossDecrease orders and ignores market orders", () => {
  const buf = new Uint8Array(2472);
  buf.fill(3, 88, 120);   // owner
  buf.fill(4, 528, 560);  // marketToken
  buf.fill(5, 560, 592);  // initialCollateralToken (set on Increase orders, 0s on Decrease orders)
  buf.fill(7, 688, 720);  // longToken
  buf.fill(8, 752, 784);  // shortToken
  buf[2104] = 6;          // LimitIncrease (GMX OrderKind = 6)
  buf[2105] = 0;          // Long (0 = Long, 1 = Short)
  buf[2106] = 1;          // shouldUnwrapNativeToken
  buf.fill(5, 2112, 2144); // collateralToken
  const writeU128 = (b: Uint8Array, off: number, val: bigint) => {
    let cur = val;
    for (let i = 0; i < 16; i++) {
      b[off + i] = Number(cur & 0xffn);
      cur >>= 8n;
    }
  };
  writeU128(buf, 2184, gmxUsd(2.5));              // $2.50 micro limit order!
  writeU128(buf, 2216, gmxUnitPrice(58_000, 8));  // trigger $58,000 BTC
  writeU128(buf, 2232, gmxUnitPrice(58_290, 8));  // acceptable $58,290

  const parsed = readGmxOrder(buf)!;
  assert.ok(parsed);
  assert.equal(parsed.owner, base58(new Uint8Array(32).fill(3)));
  assert.equal(parsed.receiver, base58(new Uint8Array(32).fill(3)));
  assert.equal(parsed.rentReceiver, base58(new Uint8Array(32).fill(3)));
  assert.equal(parsed.marketToken, base58(new Uint8Array(32).fill(4)));
  assert.equal(parsed.initialCollateralToken, base58(new Uint8Array(32).fill(5)));
  assert.equal(parsed.finalOutputToken, undefined);
  assert.equal(parsed.longToken, base58(new Uint8Array(32).fill(7)));
  assert.equal(parsed.shortToken, base58(new Uint8Array(32).fill(8)));
  assert.equal(parsed.shouldUnwrapNativeToken, true);
  assert.equal(parsed.side, "long");
  assert.equal(parsed.kind, "limit");
  assert.equal(fromGmxUsd(parsed.sizeUsd), 2.5);
  assert.ok(Math.abs(fromGmxUnitPrice(parsed.triggerPrice, 8) - 58_000) < 1e-4);

  // StopLossDecrease Short (actionKind = 8, sideByte = 1, initialCollateralToken = None, finalOutputToken = 6)
  buf.fill(0, 560, 592);
  buf.fill(6, 624, 656);
  buf[2104] = 8;
  buf[2105] = 1;
  buf[2106] = 0;
  const stopOrd = readGmxOrder(buf)!;
  assert.equal(stopOrd.side, "short");
  assert.equal(stopOrd.kind, "stop");
  assert.equal(stopOrd.initialCollateralToken, undefined);
  assert.equal(stopOrd.finalOutputToken, base58(new Uint8Array(32).fill(6)));
  assert.equal(stopOrd.shouldUnwrapNativeToken, false);

  // Market order (triggerPrice === 0n) returns null so transient keeper orders don't clutter resting orders
  writeU128(buf, 2216, 0n);
  assert.equal(readGmxOrder(buf), null);
});
