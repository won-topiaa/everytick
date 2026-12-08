import test from "node:test";
import assert from "node:assert/strict";
import { HELIUS_TIP_ACCOUNTS, onGrid, parseRpcUrls, pickTipAccount, postOnlyPacket } from "./venue.mjs";

test("parseRpcUrls splits comma-separated endpoints and preserves local-first order", () => {
  assert.deepEqual(
    parseRpcUrls(" http://127.0.0.1:8899 , https://rpc.backup.example ,, "),
    ["http://127.0.0.1:8899", "https://rpc.backup.example"],
  );
  assert.deepEqual(parseRpcUrls(""), ["https://api.mainnet-beta.solana.com"]);
});

test("pickTipAccount rotates cleanly across Helius SWQoS tip accounts", () => {
  const first = pickTipAccount(0);
  const second = pickTipAccount(1);
  assert.notEqual(first, second);
  assert.equal(pickTipAccount(HELIUS_TIP_ACCOUNTS.length), first);
});

test("onGrid formats decimals cleanly without exponent notation and postOnlyPacket disables slide", () => {
  assert.equal(onGrid(123.4567, 0.01), "123.46");
  assert.equal(onGrid(0.00000123, 1e-8), "0.00000123");
  const pkt = postOnlyPacket({ side: 1, priceInTicks: 100n, numBaseLots: 50n, clientOrderId: 1n, lastValidSlot: 999n, orderFlags: 0 });
  assert.equal(pkt.slide, false);
  assert.equal(pkt.cancelExisting, false);
});
