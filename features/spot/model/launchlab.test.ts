import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { decodePool, onLaunchLab, poolFromInit, poolOf, progress } from "./launchlab.ts";

// a stonk.fun launch on 17 Nov 2026, quoted in a tokenized stock
const MINT = "G3jG1HyhHERH8rt9gbHU3qfidPPcFPcRonGLUkBqBmAD", QUOTE = "Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8", POOL = "D63EGQsFjZMkvJopsp9xhcvv1JteUpFkXVHvFSR5pE16";

test("a launch's pool is LaunchLab's program address of the mint and its quote", () => {
  assert.equal(poolOf(MINT, QUOTE), POOL);
});

test("the pool's state reads at the offsets of the live account", () => {
  const b = Buffer.alloc(429);
  b[17] = 0;
  b.writeBigUInt64LE(1_105_000_000n, 61);   // quote raised
  b.writeBigUInt64LE(4_419_528_505n, 69);   // to graduate
  new PublicKey(MINT).toBuffer().copy(b, 205);
  new PublicKey(QUOTE).toBuffer().copy(b, 237);
  const p = decodePool(b)!;
  assert.equal(p.base, MINT); assert.equal(p.quote, QUOTE);
  assert.ok(Math.abs(progress(p) - 1_105_000_000 / 4_419_528_505) < 1e-12);
  b[17] = 2; // migrated
  assert.equal(progress(decodePool(b)!), 1);
  assert.equal(decodePool(Buffer.alloc(100)), null);
});

test("the launch transaction names its pool; one that is not the program address is not trusted", () => {
  const acc = ["payer", "creator", "global", "platform", "auth", POOL, MINT, QUOTE];
  assert.deepEqual(poolFromInit(acc, MINT), { pool: POOL, quote: QUOTE });
  assert.equal(poolFromInit([...acc.slice(0, 5), "11111111111111111111111111111111", MINT, QUOTE], MINT), null);
  assert.equal(poolFromInit(acc, QUOTE), null);
});

test("which launchpads sit on LaunchLab", () => {
  assert.ok(onLaunchLab("stonkfun") && onLaunchLab("letsbonk.fun") && onLaunchLab(null, "raydium-launchlab"));
  assert.ok(!onLaunchLab("pump.fun") && !onLaunchLab("met-dbc"));
});
