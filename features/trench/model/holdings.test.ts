import test from "node:test";
import assert from "node:assert/strict";
import { parseHoldings } from "./holdings.ts";
import { USDC_MINT, USDG_MINT } from "../../wallet/model/usdg.ts";

test("holdings distinguish confirmed empty, unverified, other owner and malformed amounts", () => {
  const empty = { owner: "A", sol: 0, phoenixUsdc: 0, rows: [] };
  assert.equal(parseHoldings(empty, "A").dollars, 0);
  for (const data of [{ error: "unavailable" }, { ...empty, owner: "B" }, { ...empty, sol: null },
    { ...empty, phoenixUsdc: null }, { ...empty, rows: null }, { ...empty, rows: [{ mint: USDC_MINT, amount: 1, raw: "unknown" }] }]) {
    assert.throws(() => parseHoldings(data, "A"));
  }
});

test("the cash display can include USDG and non-source accounts without funding a USDC order from them", () => {
  const result = parseHoldings({ owner: "A", sol: 2, phoenixUsdc: 0, rows: [
    { mint: USDG_MINT, amount: 100, raw: "100000000" }, { mint: USDC_MINT, amount: 2, raw: "2000000" },
  ] }, "A");
  assert.equal(result.dollars, 102);
  assert.equal(result.usdc, 0);
});
