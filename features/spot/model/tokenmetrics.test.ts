import test from "node:test";
import assert from "node:assert/strict";
import { buyShare1h, formatSignedUsd, isPhantomValuation, netFlow1h, tokenSignals } from "./tokenmetrics.ts";

test("netFlow1h and buyShare1h compute signed USD flow and buy dominance", () => {
  assert.equal(netFlow1h({}), null);
  assert.equal(netFlow1h({ buyUsd1h: 12_500, sellUsd1h: 4_500 }), 8_000);
  assert.equal(netFlow1h({ buyUsd1h: 1_000, sellUsd1h: 3_500 }), -2_500);
  assert.equal(buyShare1h({ buyUsd1h: 750, sellUsd1h: 250 }), 0.75);
  assert.equal(buyShare1h({ buys1h: 3, sells1h: 1 }), 0.75);
  assert.equal(buyShare1h({}), null);
});

test("formatSignedUsd prints compact signed values", () => {
  assert.equal(formatSignedUsd(null), "—");
  assert.equal(formatSignedUsd(1250), "+$1.3K");
  assert.equal(formatSignedUsd(-42_000), "−$42K");
  assert.equal(formatSignedUsd(1_450_000), "+$1.45M");
});

test("tokenSignals prioritizes authority risk, insiders, dev, top10, and net 5m buyers up to 3 chips", () => {
  const risky = tokenSignals({ mintRenounced: false, dev_pct: 18, top10_pct: 62, intel: { insidersPct: 22 } });
  assert.equal(risky.length, 3);
  assert.equal(risky[0].key, "auth");
  assert.equal(risky[0].tone, "bad");
  assert.equal(risky[1].key, "ins");
  assert.equal(risky[2].key, "dev");

  const clean = tokenSignals({ dev_pct: 0, top10_pct: 14, netBuyers5m: 9 });
  assert.deepEqual(
    clean.map((s) => [s.key, s.value, s.tone]),
    [
      ["dev", "0%", "good"],
      ["t10", "14%", "good"],
      ["nb5", "+9", "good"],
    ],
  );
});

test("isPhantomValuation scrubs dust-priced dormant xStocks and thin-pool mirages while preserving real tokens", () => {
  assert.equal(isPhantomValuation({ name: "Hewlett Packard Enterprise xStock", price: 414_156, mcap: 105.7e9, liquidity: 0, vol24h: 0.1, curve: null }), true);
  assert.equal(isPhantomValuation({ name: "Jabil xStock", price: 2_224_568, mcap: 100.3e9, liquidity: null, vol24h: 0.2, curve: null }), true);
  assert.equal(isPhantomValuation({ name: "AXT xStock", price: 308_661, mcap: 93.4e9, liquidity: 0.7, vol24h: 0.7, curve: null }), true);
  assert.equal(isPhantomValuation({ name: "Regeneron Pharmaceuticals xStock", price: 7_275_160, mcap: 90.2e9, liquidity: 0, vol24h: 0, curve: null }), true);
  assert.equal(isPhantomValuation({ name: "Fake Billion", price: 50, mcap: 50_000_000, liquidity: 50, vol24h: 10, curve: null }), true);
  assert.equal(isPhantomValuation({ name: "NVIDIA xStock", price: 142.5, mcap: 45_000_000, liquidity: 180_000, vol24h: 95_000, curve: null }), false);
  assert.equal(isPhantomValuation({ name: "Jito Staked SOL", price: 210, mcap: 2_000_000_000, liquidity: 25_000, vol24h: 150_000, curve: null }), false);
  assert.equal(isPhantomValuation({ name: "Pump Cat", price: 0.00008, mcap: 80_000, liquidity: null, vol24h: 12_000, curve: 0.42 }), false);
});
