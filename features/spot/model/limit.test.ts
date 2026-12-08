import { test } from "node:test";
import assert from "node:assert/strict";
import { SOL_MINT, USDC_MINT, atMarket, levelAt, listed, plainPrice, cleanCraft, cleanCreate, intentWords, kindOf, limitIntent, limitProblem, orderFrom, receiveAtLevel, sessionFrom, sessionState, stateWords } from "./limit.ts";

const TOK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", W = "3xdWc8XWw7jhn95yinAuBYKN4XAzFkqKQtWGca179HNS";

test("an order in Jupiter's fields: the token's price is watched, whichever way the order trades", () => {
  assert.deepEqual(limitIntent("buy", TOK, SOL_MINT, 0.9, 1), { inputMint: SOL_MINT, outputMint: TOK, triggerMint: TOK, triggerCondition: "below", kind: "buy_below" });
  assert.deepEqual(limitIntent("sell", TOK, SOL_MINT, 1.2, 1), { inputMint: TOK, outputMint: SOL_MINT, triggerMint: TOK, triggerCondition: "above", kind: "take_profit" });
});

test("a level on the far side of the market is the other kind of order, and the ticket says so", () => {
  assert.equal(limitIntent("buy", TOK, SOL_MINT, 1.1, 1).kind, "buy_above");
  assert.equal(limitIntent("buy", TOK, SOL_MINT, 1.1, 1).triggerCondition, "above");
  assert.equal(limitIntent("sell", TOK, SOL_MINT, 0.8, 1).kind, "stop_loss");
  assert.equal(limitIntent("sell", TOK, SOL_MINT, 0.8, 1).triggerCondition, "below");
  assert.match(intentWords("stop_loss", "BONK", "$0.80"), /it is a stop/);
  assert.match(intentWords("buy_above", "BONK", "$1.10"), /waits for a rise/);
  assert.equal(intentWords("buy_below", "BONK", "$0.90"), "Buys BONK when it falls to $0.90.");
});

test("what cannot be placed, and why", () => {
  const ok = { side: "buy" as const, amount: 0.5, priceUsd: 0.9, marketUsd: 1, inputUsd: 40, solBalance: 2, tokenBalance: 0 };
  assert.equal(limitProblem(ok), null);
  assert.match(limitProblem({ ...ok, priceUsd: 0 })!, /Set the price/);
  assert.match(limitProblem({ ...ok, amount: 0 })!, /how much SOL/);
  assert.match(limitProblem({ ...ok, marketUsd: null })!, /Waiting for the price/);
  assert.match(limitProblem({ ...ok, inputUsd: 4.99 })!, /least a resting limit order can be is \$5/);
  // Micro order right at market ("Now") fills immediately in 1 TX with no $5 vault floor!
  assert.equal(limitProblem({ ...ok, priceUsd: 1, marketUsd: 1, amount: 0.005, inputUsd: 0.4 }) , null);
  assert.match(limitProblem({ ...ok, amount: 1.995 })!, /Not enough SOL/);          // the fee's reserve counts
  assert.match(limitProblem({ ...ok, side: "sell", amount: 5, tokenBalance: 4 })!, /More than the wallet holds/);
  assert.match(limitProblem({ ...ok, side: "sell", amount: 5, tokenBalance: 5, solBalance: 0.001 })!, /a little SOL for the fee/);
  // balances not read yet: nothing is claimed about them
  assert.equal(limitProblem({ ...ok, solBalance: null, tokenBalance: null }), null);
});

test("about what the order gives at its level", () => {
  assert.equal(receiveAtLevel("buy", 0.5, 2, 100), 25);     // 50 dollars of SOL at 2 dollars a token
  assert.equal(receiveAtLevel("sell", 25, 2, 100), 0.5);
  assert.equal(receiveAtLevel("buy", 0.5, 2, null), null);
});

test("the server lets through only what reads as an order", () => {
  const craft = { wallet: W, inputMint: SOL_MINT, outputMint: TOK, amount: "500000000" };
  assert.deepEqual(cleanCraft(craft), craft);
  assert.equal(typeof cleanCraft({ ...craft, amount: "0.5" }), "string");
  assert.equal(typeof cleanCraft({ ...craft, amount: "0" }), "string");
  assert.equal(typeof cleanCraft({ ...craft, outputMint: SOL_MINT }), "string");
  assert.equal(typeof cleanCraft({ ...craft, wallet: "me" }), "string");
  const now = 1_800_000_000_000;
  const create = { ...craft, requestId: "d4afc85f-7c52-4e40-a5fd-cfe4eed561f5", signedTx: "A".repeat(400), triggerMint: TOK, triggerCondition: "below", triggerPriceUsd: 0.9, slippageBps: 100, expiresAt: now + 7 * 86_400_000 };
  const got = cleanCreate(create, now);
  assert.equal(typeof got, "object");
  assert.deepEqual(got, { ...create, triggerCondition: "below" });
  for (const bad of [{ triggerCondition: "sideways" }, { triggerPriceUsd: -1 }, { triggerPriceUsd: "x" }, { slippageBps: 0 }, { slippageBps: 9000 }, { slippageBps: 1.5 }, { expiresAt: now + 60_000 }, { expiresAt: now + 400 * 86_400_000 }, { triggerMint: W }, { signedTx: "<script>" }, { requestId: "x y" }])
    assert.equal(typeof cleanCreate({ ...create, ...bad }, now), "string", JSON.stringify(bad));
});

test("an order as Jupiter lists it; a row that is not a single price order is left out", () => {
  const row = { id: "o1", orderType: "single", orderState: "open", rawState: "open", inputMint: SOL_MINT, outputMint: TOK, triggerMint: TOK, initialInputAmount: "500000000", remainingInputAmount: "500000000", triggerCondition: "below", triggerPriceUsd: "0.9", slippageBps: 100, expiresAt: 1_800_600_000_000, createdAt: 1_800_000_000_000 };
  const o = orderFrom(row)!;
  assert.deepEqual(o, { id: "o1", state: "open", inputMint: SOL_MINT, outputMint: TOK, triggerMint: TOK, condition: "below", priceUsd: 0.9, input: "500000000", remaining: "500000000", slippageBps: 100, expiresAt: 1_800_600_000_000, createdAt: 1_800_000_000_000, output: null });
  assert.equal(kindOf(o), "buy_below");
  assert.equal(kindOf(orderFrom({ ...row, inputMint: TOK, outputMint: SOL_MINT, triggerCondition: "above" })!), "take_profit");
  assert.equal(kindOf(orderFrom({ ...row, inputMint: TOK, outputMint: SOL_MINT })!), "stop_loss");
  assert.equal(orderFrom({ ...row, orderType: "oco" }), null);
  assert.equal(orderFrom({ ...row, triggerPriceUsd: null }), null);
  assert.equal(orderFrom({ ...row, id: 5 }), null);
  assert.equal(orderFrom(null), null);
  // times given in seconds or as text are read too; a filled order says what it gave
  const filled = orderFrom({ ...row, orderState: "filled", expiresAt: 1_800_600_000, createdAt: "2027-01-15T08:00:00.000Z", outputAmount: "12345" })!;
  assert.equal(filled.expiresAt, 1_800_600_000_000); assert.equal(filled.createdAt, Date.parse("2027-01-15T08:00:00.000Z")); assert.equal(filled.output, "12345");
});

test("an order's state in a word, and whether the wallet can take its funds back", () => {
  assert.deepEqual(stateWords("open"), { word: "Waiting", cancellable: true, live: true });
  assert.equal(stateWords("expired").cancellable, true);            // expired funds stay in the vault until withdrawn
  assert.equal(stateWords("pending_withdraw").cancellable, true);   // a cancel that was started and not finished
  assert.equal(stateWords("executing").cancellable, false);
  assert.equal(stateWords("filled").live, false);
  assert.equal(stateWords("something_new").word, "something_new");
});

test("the wallet's session with Jupiter: used while good, renewed without the wallet, signed for again only when it must be", () => {
  const now = 1_800_000_000_000;
  const s = sessionFrom(W, { authMode: "access_refresh", accessToken: "eyJhbGciOi.payload.signature_x", refreshToken: "01a1-refresh", expiresAt: new Date(now + 15 * 60_000).toISOString(), tokenType: "Bearer" }, now)!;
  assert.equal(s.expiresAt, now + 15 * 60_000);
  assert.equal(sessionState(s, W, now), "use");
  assert.equal(sessionState(s, W, now + 14.5 * 60_000), "refresh");
  assert.equal(sessionState({ ...s, refreshToken: "" }, W, now + 16 * 60_000), "sign");
  assert.equal(sessionState(s, TOK, now), "sign");                  // another wallet's session is not this one's
  assert.equal(sessionState(null, W, now), "sign");
  assert.equal(sessionFrom(W, { error: "Unauthorized" }, now), null);
  assert.equal(sessionFrom(W, { accessToken: "has spaces in it, not a token" }, now), null);
});

test("a price as it is typed: plain digits, never an exponent", () => {
  assert.equal(plainPrice(182.456789), "182.46");
  assert.equal(plainPrice(1.23456789), "1.2346");
  assert.equal(plainPrice(0.0731234567), "0.0731235");
  assert.equal(plainPrice(0.00000021345678), "0.000000213457");
  assert.equal(plainPrice(2e-12), "0.000000000002");
  assert.equal(plainPrice(0), ""); assert.equal(plainPrice(null), ""); assert.equal(plainPrice(NaN), "");
  assert.ok(Math.abs(levelAt(2, -5) - 1.9) < 1e-12);
});

test("an order prepared and never signed does not stay on the list as if it were being placed", () => {
  const now = 1_800_000_000_000;
  assert.equal(listed({ state: "pending", createdAt: now - 30_000 }, now), true);      // on its way
  assert.equal(listed({ state: "pending", createdAt: now - 10 * 60_000 }, now), false); // never signed
  assert.equal(listed({ state: "open", createdAt: now - 10 * 86_400_000 }, now), true);
  assert.equal(listed({ state: "expired", createdAt: now - 40 * 86_400_000 }, now), true);   // its funds are still in the vault
  assert.equal(listed({ state: "filled", createdAt: now }, now), false);
});

test("the field opens on the price now, rounded: that is not 'above the market'", () => {
  assert.equal(atMarket(1.0002, 1), true); assert.equal(atMarket(1.001, 1), false); assert.equal(atMarket(1, 0), false);
  assert.equal(limitIntent("buy", TOK, SOL_MINT, 1.0002, 1).kind, "buy_below");     // a hair over, from rounding
  assert.equal(limitIntent("sell", TOK, SOL_MINT, 0.9998, 1).kind, "take_profit");
  assert.match(intentWords("buy_below", "BONK", "$1", true), /would fill right away/);
});

test("USDC-quoted spot limit orders check USDC balance directly and price without needing SOL USD", () => {
  assert.deepEqual(limitIntent("buy", TOK, USDC_MINT, 0.9, 1), {
    inputMint: USDC_MINT,
    outputMint: TOK,
    triggerMint: TOK,
    triggerCondition: "below",
    kind: "buy_below",
  });
  assert.deepEqual(limitIntent("sell", TOK, USDC_MINT, 1.25, 1), {
    inputMint: TOK,
    outputMint: USDC_MINT,
    triggerMint: TOK,
    triggerCondition: "above",
    kind: "take_profit",
  });

  // Trader with 100 USDC and 0.02 SOL for gas can place a $50 USDC limit buy without needing 0.35 SOL
  assert.equal(
    limitProblem({
      side: "buy",
      amount: 50,
      priceUsd: 2,
      marketUsd: 2.5,
      inputUsd: 50,
      solBalance: 0.02,
      usdcBalance: 100,
      tokenBalance: 0,
      quoteAsset: "USDC",
    }),
    null,
  );
  assert.match(
    limitProblem({
      side: "buy",
      amount: 150,
      priceUsd: 2,
      marketUsd: 2.5,
      inputUsd: 150,
      solBalance: 0.02,
      usdcBalance: 100,
      tokenBalance: 0,
      quoteAsset: "USDC",
    })!,
    /Not enough USDC/,
  );

  // receiveAtLevel works for USDC even when solUsd is null
  assert.equal(receiveAtLevel("buy", 50, 2, null, "USDC"), 25);
  assert.equal(receiveAtLevel("sell", 25, 2, null, "USDC"), 50);
});
