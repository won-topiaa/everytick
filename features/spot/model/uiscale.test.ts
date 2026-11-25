import test from "node:test";
import assert from "node:assert/strict";
import { multAt, NO_SCALE, readUiScale, unscaled } from "./uiscale.ts";

// the accounts as mainnet returned them on 2026-11-11
const anthropic = { owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", data: { parsed: { info: { decimals: 9, extensions: [
  { extension: "transferFeeConfig", state: {} },
  { extension: "scaledUiAmountConfig", state: { authority: "WV9PJN7XTmTLVwbutCLFxp8TyePee6Xq5mRq6Fti5Wc", multiplier: "1", newMultiplier: "10", newMultiplierEffectiveTimestamp: 1793851320 } },
  { extension: "tokenMetadata", state: {} },
] } } } };
const openai = { data: { parsed: { info: { extensions: [{ extension: "scaledUiAmountConfig", state: { multiplier: "1", newMultiplier: "1.4861347", newMultiplierEffectiveTimestamp: 1784305800 } }] } } } };
const jup = { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { info: { decimals: 6, extensions: [] } } } };

test("the multiplier and its scheduled successor are read from the mint", () => {
  assert.deepEqual(readUiScale(anthropic), { multiplier: 1, next: 10, nextAt: 1793851320_000 });
  assert.deepEqual(readUiScale(openai), { multiplier: 1, next: 1.4861347, nextAt: 1784305800_000 });
});
test("an ordinary token, and anything unreadable, is unscaled", () => {
  for (const a of [jup, { data: { parsed: { info: {} } } }, { data: ["base64", "x"] }, null, undefined, "nope", { data: { parsed: { info: { extensions: [{ extension: "scaledUiAmountConfig" }] } } } }]) assert.deepEqual(readUiScale(a), NO_SCALE);
  assert.equal(unscaled(readUiScale(jup)), true);
  assert.equal(unscaled(readUiScale(anthropic)), false);
});
test("a nonsense multiplier is treated as none", () => {
  const bad = { data: { parsed: { info: { extensions: [{ extension: "scaledUiAmountConfig", state: { multiplier: "0", newMultiplier: "-3", newMultiplierEffectiveTimestamp: "soon" } }] } } } };
  assert.deepEqual(readUiScale(bad), NO_SCALE);
});
test("the multiplier in force changes at the scheduled moment", () => {
  const s = readUiScale(anthropic);
  assert.equal(multAt(s, 1793851320_000 - 1), 1);
  assert.equal(multAt(s, 1793851320_000), 10);
  assert.equal(multAt(s, Date.UTC(2026, 10, 11)), 10);
  assert.equal(multAt(NO_SCALE, Date.now()), 1);
});
test("the price that started this: 890 per raw unit is 89 per displayed unit", () => {
  const usd = 487.5, rawBase = 0.5443; // a real print from the tape
  const m = multAt(readUiScale(anthropic), 1794392747000);
  assert.ok(Math.abs(usd / (rawBase * m) - 89.56) < 0.01);
});
