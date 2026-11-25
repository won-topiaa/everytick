import { test } from "node:test";
import assert from "node:assert/strict";
import { fromUnits, sendProblem, sendable, toUnits, SOL_MINT } from "./send.ts";

test("amounts in units, exactly", () => {
  assert.equal(toUnits("1,234.5", 6), 1234500000n);
  assert.equal(toUnits("0.000000001", 9), 1n);
  assert.equal(toUnits("0.0000001", 6), null);
  assert.equal(toUnits("0", 6), null);
  assert.equal(toUnits("abc", 6), null);
  assert.equal(toUnits(".5", 2), 50n);
  assert.equal(fromUnits(1234500000n, 6), "1234.5");
  assert.equal(fromUnits(5n, 9), "0.000000005");
  assert.equal(fromUnits(7n, 0), "7");
});
test("what can be sent, and why not", () => {
  assert.equal(sendable(1_000_000_000n, SOL_MINT), 990_000_000n);
  assert.equal(sendable(5_000_000n, SOL_MINT), 0n);
  assert.equal(sendable(42n, "X"), 42n);
  const me = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9", to = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  assert.equal(sendProblem({ to: "", me, units: 1n, max: 2n }), "Paste the address to send to.");
  assert.equal(sendProblem({ to: "hello", me, units: 1n, max: 2n }), "That is not a Solana address.");
  assert.equal(sendProblem({ to: me, me, units: 1n, max: 2n }), "That is this wallet.");
  assert.equal(sendProblem({ to, me, units: 3n, max: 2n }), "More than this wallet can send.");
  assert.equal(sendProblem({ to, me, units: 2n, max: 2n }), null);
});
