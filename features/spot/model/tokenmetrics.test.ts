import test from "node:test";
import assert from "node:assert/strict";
import { buyShare1h, formatSignedUsd, netFlow1h, tokenSignals } from "./tokenmetrics.ts";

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
