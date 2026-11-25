import { test } from "node:test";
import assert from "node:assert/strict";
import { isRugLike, liqWords, readLiq, type RawLiq } from "./liquidity.ts";

const SOL = "So11111111111111111111111111111111111111112", TOK = "C2Z6X1dCM2wGQNAgWgXBcfjdY7xXEkZCgBy7Z1mBAGS";
const raw = (kind: RawLiq["kind"], qd: string, qa: string): RawLiq => ({ seq: 1, slot: 1, at: 1, sig: "s", kind, pool: "P", legs: [{ mint: TOK, delta: "1000", after: "5000" }, { mint: SOL, delta: qd, after: qa }] });
const facts = () => ({ symbol: "WOOF", name: "Woof", icon: null, decimals: 6, price: 0.01 });

test("a new pool, an add and a pull, in dollars", () => {
  const n = readLiq(raw("new", "10000000000", "10000000000"), "Meteora DAMM", facts, 150)!;
  assert.equal(n.usd, 3000); assert.deepEqual(liqWords(n), { what: "New pool", size: "$3K" });
  const r = readLiq(raw("remove", "-78000000000", "22000000000"), "Raydium", facts, 150)!;
  assert.equal(Math.round(r.share! * 100), 78); assert.equal(r.usd, 23400);
  assert.deepEqual(liqWords(r), { what: "Pulled", size: "−$23K · 78%" });
  assert.equal(isRugLike(r), true);
});
test("not a pool we name, or no quote side: nothing", () => {
  assert.equal(readLiq(raw("add", "1", "2"), null, facts, 150), null);
  assert.equal(readLiq({ ...raw("add", "1", "2"), legs: [{ mint: TOK, delta: "1", after: "2" }, { mint: "X", delta: "1", after: "2" }] }, "Orca", facts, 150), null);
});
