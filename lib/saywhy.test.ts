import { test } from "node:test";
import assert from "node:assert/strict";
import { sayWhy, plain, cancelled } from "./saywhy.ts";

const F = "The order was not sent.";
test("what wallets, nodes and the chain really throw becomes one plain sentence", () => {
  const cases: [unknown, string][] = [
    [new Error("WalletSignTransactionError: User rejected the request."), "Cancelled in your wallet."],
    [new Error("Transaction cancelled"), "Cancelled in your wallet."],
    [new Error("failed to send transaction: Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1771"), "The price moved past your slippage limit. Try again."],
    [new Error("Transaction simulation failed: Attempt to debit an account but found no record of a prior credit."), "Your wallet needs a little more SOL for the network fee."],
    [new Error("TransactionExpiredBlockheightExceededError: Signature 5x… has expired: block height exceeded."), "The transaction expired before it landed. Try again."],
    [new TypeError("Failed to fetch"), "No answer from the network. Check your connection and try again."],
    [new TypeError("Load failed"), "No answer from the network. Check your connection and try again."],
    [new Error("429 Too Many Requests"), "The service is busy. Check the transaction status before trying again."],
    ["WalletNotConnectedError", "Connect a wallet first."],
    [new Error("{\"error\":\"unexpected_register_transaction_instruction\"}"), "Your wallet modified the registration transaction. Try again without wallet guard extensions."],
    [new Error("The exchange rejected this: Trader is not frozen; delegated capability update denied"), "Your Margin account is already open."],
  ];
  for (const [e, want] of cases) assert.equal(sayWhy(e, F), want, String(e));
});
test("our own sentences pass; developer text never reaches the screen", () => {
  assert.equal(sayWhy(new Error("Not enough margin for this order. Lower the size or add funds."), F), "Not enough margin for this order. Lower the size or add funds.");
  for (const raw of ["rpc", "Cannot read properties of undefined (reading 'tx')", "Unexpected token < in JSON at position 0", "status 500", "{\"error\":\"bad\"}", "TypeError: x is not a function", "custom program error: 0x1786", "invalid_request", "", "something broke"])
    assert.equal(sayWhy(new Error(raw), F), F, raw);
  assert.equal(sayWhy(null, F), F); assert.equal(sayWhy(undefined, F), F);
});
test("plain and cancelled", () => {
  assert.ok(plain("That size is below this market's minimum."));
  assert.ok(!plain("lowercase start.")); assert.ok(!plain("No stop at the end")); assert.ok(!plain("Error: 0xdeadbeef."));
  assert.ok(cancelled(new Error("User rejected the request."))); assert.ok(!cancelled(new Error("Failed to fetch")));
});
test("a sentence of ours with the word cancel in it is not a wallet cancel", () => {
  assert.equal(sayWhy(new Error("Could not cancel the order. Try again."), F), "Could not cancel the order. Try again.");
});
