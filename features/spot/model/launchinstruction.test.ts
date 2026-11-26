import { test } from "node:test";
import assert from "node:assert/strict";
import { LAUNCHLAB } from "./launchlab.ts";
import { BONK_PLATFORMS, MOONSHOT_PARTNER, STONK_PLATFORM } from "./tokenpads.ts";
import { originOfMint } from "./launchinstruction.ts";

const keys = ["payer", "creator", "config", STONK_PLATFORM, "authority", "D63EGQsFjZMkvJopsp9xhcvv1JteUpFkXVHvFSR5pE16", "G3jG1HyhHERH8rt9gbHU3qfidPPcFPcRonGLUkBqBmAD", "Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8", LAUNCHLAB, "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN"];
const ray = { programIdIndex: 8, accounts: Uint8Array.from([0,1,2,3,4,5,6,7]), data: Buffer.from("4399af27da102620", "hex") };
const dbc = { programIdIndex: 9, accounts: Uint8Array.from([2,4,1,6,7,5]), data: Buffer.from("8c55d7b06636684f", "hex") };

test("a Raydium launch carries its partner, verified pool and mint", () => {
  assert.deepEqual(originOfMint(keys, [ray], 6), { launchpad: "stonkfun", pool: keys[5] });
  assert.equal(originOfMint(keys.map(k => k === STONK_PLATFORM ? [...BONK_PLATFORMS][0] : k), [ray], 6)?.launchpad, "letsbonk.fun");
  assert.equal(originOfMint(keys.map(k => k === STONK_PLATFORM ? "another partner" : k), [ray], 6)?.launchpad, "raydium-launchlab");
  assert.equal(originOfMint(keys, [ray], 7), null);
  assert.equal(originOfMint(keys, [{ ...ray, data: Buffer.alloc(8) }], 6), null);
});
test("Meteora DBC must initialize this mint, even when Raydium is also in the transaction keys", () => {
  assert.equal(originOfMint(keys, [dbc], 6)?.launchpad, "met-dbc");
  assert.equal(originOfMint(keys.map((k, i) => i === 2 ? MOONSHOT_PARTNER : k), [dbc], 6)?.launchpad, "moonshot");
  assert.equal(originOfMint(keys.map((k, i) => i === 6 ? "7xBAGS" : k), [dbc], 6)?.launchpad, "bags.fun");
  assert.equal(originOfMint(keys, [dbc], 7), null);
  assert.equal(originOfMint(keys, [], 6), null);
  assert.equal(originOfMint(keys, [{ ...dbc, data: Buffer.alloc(8) }], 6), null);
});
