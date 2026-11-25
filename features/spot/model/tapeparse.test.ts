import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ANY_TX_VERSION, b58, deltas, fromGeyser, geyserIsV1, parsePrint, PYUSD, readRpc, USD1, USDC, USDS, USDT, WSOL, type Norm, type TB } from "./tapeparse.ts";

// Real mainnet transactions of 2026-11-11 (getTransaction, json encoding), cut down to the fields the reader
// uses. Every expected number below was worked out by hand from their balances, not by running this code.
/* eslint-disable @typescript-eslint/no-explicit-any */
const load = (name: string): any => JSON.parse(readFileSync(new URL("./fixtures/tape/" + name + ".json", import.meta.url), "utf8"));
const norm = (name: string): Norm => { const r = readRpc(load(name)); assert.equal(r.ok, true, name + " should read"); return (r as { ok: true; n: Norm }).n; };
const near = (got: number | null | undefined, want: number, why: string) => assert.ok(got != null && Math.abs(got - want) <= Math.abs(want) * 1e-9, why + ": got " + got + ", want " + want);

const ANTHROPIC = "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw";   // Token-2022, displayed ×10, 1% transfer fee
const SOL_USD = 84;   // about where SOL traded in these transactions (83.86 and 83.89 in the two that swapped it)

test("the dollar tokens are the real ones", () => {
  // the mistyped USDC address that cost the tape every USDC trade was the right length and alphabet too:
  // only real swaps (below) can tell a right address from a plausible one
  assert.equal(USDC, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  assert.equal(USDT, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB");
  const seen = new Set<string>();
  for (const f of ["v1-buy-usdc-pool", "v1-split-two-pools", "v0-routed-through-token"]) for (const t of load(f).result.meta.preTokenBalances) seen.add(t.mint);
  assert.ok(seen.has(USDC), "USDC as it appears on chain");
  assert.equal(USD1, "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB");
  const one = new Set<string>();
  for (const f of ["usd1-buy", "usd1-sell"]) for (const t of load(f).result.meta.preTokenBalances) one.add(t.mint);
  assert.ok(one.has(USD1), "USD1 as it appears on chain");
  assert.equal(PYUSD, "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo");
  assert.equal(USDS, "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA");
  const more = new Set<string>();
  for (const f of ["pyusd-buy", "pyusd-sell", "usds-sell"]) for (const t of load(f).result.meta.preTokenBalances) more.add(t.mint);
  assert.ok(more.has(PYUSD), "PYUSD as it appears on chain");
  assert.ok(more.has(USDS), "USDS as it appears on chain");
});

const PRIME = "3b8X44fLF9ooXaUm3hhSgjpmVs6rZZ3pPoGnGahc3Uu7", JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
test("a token quoted in PYUSD: bought with USDC through a PYUSD pool, priced at that pool", () => {
  const p = parsePrint(norm("pyusd-buy"), PRIME, SOL_USD);
  assert.ok(p);
  // the buyer's 12,472.880168 USDC became 12,471.235708 PYUSD on the way; the pool took that for 11,662.591571 tokens
  near(p.quote, 12471.235708, "dollars the pool was paid, not what the buyer first spent");
  near(p.base, 11662.591571, "tokens");
  assert.equal(p.side, "buy");
  assert.equal(p.wallet, "2v3CzEvdBVhC1z1PfLQvu6usyign377LfGtxhyNgqvyt");
});

test("a token quoted in PYUSD: sold for SOL through the PYUSD pool, priced in dollars at that pool (version 1)", () => {
  const p = parsePrint(norm("pyusd-sell"), PRIME, SOL_USD);
  assert.ok(p);
  // 200 tokens to the pool for 213.823389 PYUSD, which the route turned into USDC and then 2.52 SOL for the seller
  near(p.quote, 213.823389, "dollars the pool paid");
  near(p.base, 200, "tokens");
  near(p.price, 1.069116945, "price");
  assert.equal(p.side, "sell");
  assert.equal(p.sol, null);
  assert.equal(p.wallet, "4iDLwbSB2ZxPVurj1SqVJLYykpLxzHWgL5K6qVFR58MQ");
});

test("an order split between a pool we can price and one we cannot prints whole, from the seller's own balances", () => {
  // 0.088168394 JitoSOL sold for 9.58043 USDC: 0.01599038 of it through a USDS pool (1.738226 USDS), the other
  // 0.072178014 swapped for mSOL on the way, which has no price here. The pool alone would say 0.016 for $1.74.
  const p = parsePrint(norm("usds-sell"), JITOSOL, SOL_USD);
  assert.ok(p);
  near(p.base, 0.088168394, "the whole order");
  near(p.quote, 9.58043, "what the seller received");
  assert.equal(p.side, "sell");
  assert.equal(p.wallet, "HHDs4wCwABw2GXtZYQkXo6nMXSiBMRPu3vB1zeUgFnBq");
  // the price is the USDS pool's to within a tenth of a percent: the two agree, which is why the whole is taken
  assert.ok(Math.abs(p.price / (1.738226 / 0.01599038) - 1) < 0.001, String(p.price));
});

test("the whole-order reading needs the rest to have gone through a pool we cannot price: otherwise the pools' figures stand", () => {
  // the same sale with the mSOL pool's leg taken away: the seller's balance still says 0.088 left it, but nothing
  // shows where the other 0.072 went (a transfer fee kept on the way looks like this), so the pool's share is printed
  const n = norm("usds-sell");
  const MSOL_POOL = n.postTok.find((t) => t.mint === JITOSOL && t.owner.startsWith("8dxebM"))!.owner;
  const without: Norm = { ...n, preTok: n.preTok.filter((t) => t.owner !== MSOL_POOL), postTok: n.postTok.filter((t) => t.owner !== MSOL_POOL) };
  const p = parsePrint(without, JITOSOL, SOL_USD);
  assert.ok(p);
  near(p.base, 0.01599038, "the priced pool's share only");
  near(p.quote, 1.738226, "what that pool paid");
});

const GMERICA = "CxGFPhPYH28qcUNCLnY1WhmUHc9VPH5Q9mHAyeW92USA";
test("a token quoted in USD1: a buy is priced by what the pool was paid", () => {
  const p = parsePrint(norm("usd1-buy"), GMERICA, SOL_USD);
  assert.ok(p, "a trade the tape did not see while USD1 was unknown to it");
  // the buyer paid 5 USD1; 0.025 went to the launchpad, the pool got 4.975 and gave 1,369,224.965964 tokens
  near(p.quote, 4.975, "dollars the pool was paid");
  near(p.base, 1369224.965964, "tokens");
  near(p.price, 4.975 / 1369224.965964, "price");
  assert.equal(p.side, "buy");
  assert.equal(p.sol, null);
  assert.equal(p.wallet, "GdDB5Q4bAZ6jm2dDyPbGBmJL6rPkvJxrpgZg9TdCobK2");
});

test("a token quoted in USD1: a sale routed on through USDC into another token is priced at the USD1 pool", () => {
  const p = parsePrint(norm("usd1-sell"), GMERICA, SOL_USD);
  assert.ok(p);
  // the pool took 200,721.045872 tokens and paid 0.674795 USD1, which the route then turned into something else
  near(p.quote, 0.674795, "dollars the pool paid");
  near(p.base, 200721.045872, "tokens");
  near(p.price, 0.674795 / 200721.045872, "price");
  assert.equal(p.side, "sell");
  assert.equal(p.wallet, "356r9dR3ZWPRoXJnQ3owGk6QAQsm7RfKLotNegA7TCBJ");
});

test("a version 1 buy in a USDC pool is read, priced per displayed unit", () => {
  const p = parsePrint(norm("v1-buy-usdc-pool"), ANTHROPIC, SOL_USD, 10);
  assert.ok(p, "the trade the tape never saw");
  // the pool was paid 863.123044 USDC and gave 0.964660951 raw tokens (the buyer received 1% less: transfer fee)
  near(p.quote, 863.123044, "dollars paid");
  near(p.base, 9.64660951, "tokens, displayed");
  near(p.price, 863.123044 / 9.64660951, "price");
  assert.equal(Math.round(p.price * 100) / 100, 89.47);
  assert.equal(p.side, "buy");
  assert.equal(p.sol, null);
  assert.equal(p.wallet, "FhXKpsHeYm1SFsybKZTv92dQMoPmGWQ7BzGEmQoJigh3");
  assert.equal(p.id, "3G3w54kdwPUpBiJ9XhDjiTt6ZGXbSNHNnJFBvHktN7Rd4KnbQcRgXiGewapemooyJr7RHFJLW4TGD4zsuLrU6LxD");
  assert.equal(p.time, 1794393470_000);
  assert.equal(p.slot, 468092549);
  // unscaled, the same trade is ten times the price for a tenth of the tokens
  near(parsePrint(norm("v1-buy-usdc-pool"), ANTHROPIC, SOL_USD)?.price, 863.123044 / 0.964660951, "raw price");
});

test("adding liquidity is not a trade", () => {
  // token and USDC both went into the pool: nothing was bought or sold
  assert.equal(parsePrint(norm("v1-add-liquidity"), ANTHROPIC, SOL_USD, 10), null);
  assert.equal(parsePrint(norm("v1-add-liquidity-new-position"), ANTHROPIC, SOL_USD, 10), null);
});

test("an order split over several pools is one print with the whole size", () => {
  const two = parsePrint(norm("v1-split-two-pools"), ANTHROPIC, SOL_USD, 10);
  assert.ok(two);
  near(two.quote, 27.96136 + 6.33864, "two pools, dollars");
  near(two.base, (0.031240688 + 0.007059021) * 10, "two pools, tokens");
  assert.equal(two.side, "buy");
  // sent through a relayer that pays the fee: the trader is the second signer, whose balances moved
  assert.equal(two.wallet, "AuaJPxzLnEqEmK81UxqLgEmREaEwzTQqBUS49JyHfiwD");
  const three = parsePrint(norm("v1-split-three-pools"), ANTHROPIC, SOL_USD, 10);
  assert.ok(three);
  near(three.quote, 18.189315 + 15.953123 + 6.368287, "three pools, dollars");
  near(three.base, (0.020322895 + 0.017824294 + 0.007138381) * 10, "three pools, tokens");
  assert.equal(three.wallet, "ziKKXDe7HnMG9YELLUXbdLbzcwbwiWNF6U55kHXYiEj");
  for (const p of [two, three]) assert.ok(p.price > 89 && p.price < 90, "split orders price where the single-pool trades do: " + p.price);
});

test("a token that is only a step of a route is still priced at its pool", () => {
  // SOL -> USDC -> ANTHROPIC -> a memecoin quoted in ANTHROPIC; version 0, accounts loaded from address tables
  const hop = norm("v0-routed-through-token");
  const p = parsePrint(hop, ANTHROPIC, SOL_USD, 10);
  assert.ok(p);
  near(p.quote, 11.359654, "dollars");
  near(p.base, 0.12692254, "tokens");
  // SOL itself, in the same transaction: priced by the dollars paid for it and by nothing else
  const s = parsePrint(hop, WSOL, SOL_USD);
  assert.ok(s);
  near(s.price, 11.359654 / 0.1354644, "SOL in dollars");
  assert.equal(s.side, "sell");
  assert.equal(s.sol, null);

  const through = norm("v1-split-through-sol");
  const q = parsePrint(through, ANTHROPIC, SOL_USD, 10);
  assert.ok(q);
  near(q.quote, 15.376301 + 8.649168, "two pools, dollars");
  near(q.base, (0.017193585 + 0.009663869) * 10, "two pools, tokens");
  near(parsePrint(through, WSOL, SOL_USD)?.price, 24.025469 / 0.286386896, "SOL in dollars");
});

test("a token whose pool was paid in another token is priced by what the trader paid", () => {
  // Memecoins quoted in ANTHROPIC: their pool received ANTHROPIC, which is neither SOL nor dollars.
  // USDC -> ANTHROPIC -> memecoin, by the second signer: 35 USDC for 214,647.842105 tokens, route fees included.
  const a = parsePrint(norm("v1-split-two-pools"), "4Wdn6GGJLdyeMLLfzu3pPQMmf9Kivd8e9xmbLb2bpump", SOL_USD);
  assert.ok(a);
  near(a.quote, 35, "dollars");
  near(a.base, 214647.842105, "tokens");
  assert.equal(a.side, "buy", "the signer received the token: a buy, though its balances have a pool's shape reversed");
  assert.equal(a.sol, null, "its few lamports of costs are not part of the price");
  assert.equal(a.wallet, "AuaJPxzLnEqEmK81UxqLgEmREaEwzTQqBUS49JyHfiwD");
  const b = parsePrint(norm("v1-split-three-pools"), "2s9ycNwMgVCB4SWtXmTu14w1ospd88MVYZdHLVEHLdVC", SOL_USD);
  assert.ok(b);
  near(b.quote, 41.337474, "dollars");
  near(b.base, 635664.376819, "tokens");
  assert.equal(b.side, "buy");
  // SOL -> USDC -> ANTHROPIC -> memecoin, by the fee payer: its SOL, less the fee and the rent of the account it
  // opened. The pools along the way were paid 0.1356 SOL; what is left over is tips and other rent.
  const c = parsePrint(norm("v0-routed-through-token"), "3RNeiQXq3UJSsXhnzcT9VZn23GRmSmt6JGaMAMs9JcCr", SOL_USD);
  assert.ok(c);
  near(c.sol, 0.137093852 - 0.000005412 - 0.00203928, "SOL the payer spent on the trade");
  assert.ok(Math.abs(c.sol! / 0.1356 - 1) < 0.01, "within 1% of what the pools were paid");
  near(c.base, 286395.522837, "tokens");
  assert.equal(c.side, "buy");
});

test("SOL legs: a pool's wrapped SOL, a curve's own lamports", () => {
  const buy = parsePrint(norm("v1-buy-sol-pool"), "6Na6huTtPekKeeJpmtpq8mw2ZVAC2qCaRBj8KeB4pump", SOL_USD);
  assert.ok(buy);
  near(buy.sol, 0.8855104, "SOL the pool was paid");
  near(buy.quote, 0.8855104 * SOL_USD, "dollars");
  near(buy.base, 3117589.038177, "tokens");
  assert.equal(buy.side, "buy");
  assert.equal(buy.wallet, "pgm6m3FiaoaE2Ggse4qdfsL4Kvnm8jx7Cfs2MTt6jEo");

  // pump.fun curve: the SOL sits in the curve account itself. The buyer is a program's vault that signed
  // nothing and holds more of the token than the curve does, so its balances are the curve's mirror image.
  const CURVE = "8XEWzDtk4uW8SGega8Fz8BAQufv4v9cMZdQbsMNncdgS";   // owned by the pump.fun program (checked on chain)
  const MAYHEM = "2NwC4GCHDVJgc8w47zEQKq2R7e5F5qqU5oGtRp3Mpump";
  const curve = parsePrint(norm("v0-curve-buy-relayed"), MAYHEM, SOL_USD, 1, new Set([CURVE]));
  assert.ok(curve);
  near(curve.sol, 0.026493263, "SOL the curve was paid");
  near(curve.base, 9933221.405528, "tokens");
  assert.equal(curve.side, "buy", "the tape knows the launch curve: the curve is the pool");
  assert.equal(curve.wallet, "BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s", "the vault that received the tokens, not the relayer that paid the fee");
  // Without that knowledge the deeper holder is taken for the pool, which here is the wrong end. Price and
  // size do not depend on it; this line records the known limit rather than a wish.
  const blind = parsePrint(norm("v0-curve-buy-relayed"), MAYHEM, SOL_USD);
  assert.ok(blind);
  near(blind.price, curve.price, "same price from either end");
  near(blind.base, curve.base, "same size from either end");
  assert.equal(blind.side, "sell");

  const sell = parsePrint(norm("v1-sell-paid-in-sol"), "Fr2XeYLcQCGrqtYV9E9briTL4KEavUq9P5zhsRYQpump", SOL_USD);
  assert.ok(sell);
  near(sell.sol, 0.0325792, "SOL the pool paid out");
  near(sell.base, 219089.799904, "tokens");
  assert.equal(sell.side, "sell");
});

test("dust, and a mint that is not in the transaction, print nothing", () => {
  assert.equal(parsePrint(norm("v1-dust"), "HwUjcLCcnL2z766ReEKmynZTeY1516SPX47irXDpump", SOL_USD), null);
  assert.equal(parsePrint(norm("v1-buy-usdc-pool"), "6Na6huTtPekKeeJpmtpq8mw2ZVAC2qCaRBj8KeB4pump", SOL_USD), null);
});

// ---------- constructed cases (no real transaction of this shape at hand) ----------

const tb = (owner: string, mint: string, raw: bigint, dec: number): TB => ({ owner, mint, raw, dec });
const made = (preTok: TB[], postTok: TB[], keys = ["payer"], pre = [1e9], post = [1e9 - 5000], signers = 1): Norm => ({ sig: "made", slot: 1, time: 1000, keys, signers, fee: 5000, pre, post, preTok, postTok, rx: null });
const TOK = "TokenMint1111111111111111111111111111111111";

test("an authority that only passes SOL between its pools has not traded SOL", () => {
  // USDC -> SOL -> TOKEN, all three pools held by one authority. Vault sizes picked so that sums of divided
  // amounts do not cancel (they left 2.3e-10 SOL): in integers they cancel exactly.
  const a = 812_345_678_901_234n, b = 301_234_567_890_123n, s = 1_190_476_190n;
  const n = made(
    [tb("auth", WSOL, a, 9), tb("auth", WSOL, b, 9), tb("auth", USDC, 5_000_000_000_000n, 6), tb("auth", TOK, 9_000_000_000_000n, 6)],
    [tb("auth", WSOL, a - s, 9), tb("auth", WSOL, b + s, 9), tb("auth", USDC, 5_000_100_000_000n, 6), tb("auth", TOK, 8_999_000_000_000n, 6)],
  );
  assert.notEqual(0 - Number(a) / 1e9 - Number(b) / 1e9 + Number(a - s) / 1e9 + Number(b + s) / 1e9, 0, "the float sum this replaces does leave a remainder here");
  assert.equal(deltas(n).has("auth|" + WSOL), false);
  assert.equal(parsePrint(n, WSOL, SOL_USD), null);
  // and the token is priced by the dollars that came in: 100 USDC for 1000 tokens
  near(parsePrint(n, TOK, SOL_USD)?.price, 0.1, "token price");
});

test("one authority, a SOL pool and a dollar pool of the token: both legs are the trade", () => {
  const n = made(
    [tb("auth", WSOL, 50_000_000_000n, 9), tb("auth", USDC, 9_000_000_000n, 6), tb("auth", TOK, 900_000_000n, 6)],
    [tb("auth", WSOL, 51_000_000_000n, 9), tb("auth", USDC, 9_168_000_000n, 6), tb("auth", TOK, 600_000_000n, 6)],
  );
  const p = parsePrint(n, TOK, SOL_USD);
  assert.ok(p);
  near(p.quote, 84 + 168, "1 SOL and 168 USDC");
  near(p.base, 300, "tokens");
  near(p.sol, 1, "the SOL part");
});

test("a few lamports arriving at the pool account do not hide its dollar leg", () => {
  // the pool account is topped up for rent in the same transaction
  const n = made(
    [tb("pool", USDC, 1_000_000_000n, 6), tb("pool", TOK, 500_000_000n, 6)],
    [tb("pool", USDC, 1_100_000_000n, 6), tb("pool", TOK, 490_000_000n, 6)],
    ["payer", "pool"], [1e9, 5_000_000], [1e9 - 15_000, 5_010_000],
  );
  const p = parsePrint(n, TOK, SOL_USD);
  assert.ok(p);
  near(p.quote, 100 + 0.00001 * SOL_USD, "dollars");
  near(p.base, 10, "tokens");
});

test("a signer is never the pool, even when its balances have a pool's shape", () => {
  // the trader signs second (a relayer pays the fee) and sells 10 tokens into the pool for 100 USDC, of which
  // it nets 99; pool and trader move opposite ways, and without the signer rule the larger token amount won
  const pre = [tb("pool", USDC, 1_000_000_000n, 6), tb("pool", TOK, 500_000_000n, 6), tb("trader", USDC, 0n, 6), tb("trader", TOK, 10_100_000n, 6)];
  const post = [tb("pool", USDC, 900_000_000n, 6), tb("pool", TOK, 510_000_000n, 6), tb("trader", USDC, 99_000_000n, 6), tb("trader", TOK, 0n, 6)];
  const p = parsePrint(made(pre, post, ["relayer", "trader", "pool"], [1e9, 1e9, 1e9], [1e9 - 5000, 1e9, 1e9], 2), TOK, SOL_USD);
  assert.ok(p);
  assert.equal(p.side, "sell");
  near(p.quote, 100, "the pool's dollars, not the trader's net");
  near(p.base, 10, "the tokens the pool received");
  assert.equal(p.wallet, "trader");
  // the same balances with the trader not signing (a program's vault that sells all it has): the pool is the
  // one still holding the token afterwards
  const q = parsePrint(made(pre, post, ["relayer", "trader", "pool"], [1e9, 1e9, 1e9], [1e9 - 5000, 1e9, 1e9], 1), TOK, SOL_USD);
  assert.ok(q);
  assert.equal(q.side, "sell");
  near(q.quote, 100, "the pool's dollars");
  assert.equal(q.wallet, "trader", "the account that gave the tokens, though it did not sign");
  // and a known pool address outranks that guess either way
  assert.equal(parsePrint(made(pre, post, ["relayer", "trader", "pool"], [1e9, 1e9, 1e9], [1e9 - 5000, 1e9, 1e9], 1), TOK, SOL_USD, 1, new Set(["trader"]))?.side, "buy");
});

test("a vault that does not sign: facing several pools, and with a token that keeps a transfer fee", () => {
  // found in review: the vault buys 100 from two pools (60 and 40). No single pool is its mirror image, and the
  // largest leg — the vault itself — used to win, printing the buy as a sell by the relayer.
  const buy = made(
    [tb("poolA", USDC, 0n, 6), tb("poolA", TOK, 900_000_000n, 6), tb("poolB", USDC, 0n, 6), tb("poolB", TOK, 700_000_000n, 6), tb("vault", USDC, 100_000_000n, 6), tb("vault", TOK, 0n, 6)],
    [tb("poolA", USDC, 60_000_000n, 6), tb("poolA", TOK, 840_000_000n, 6), tb("poolB", USDC, 40_000_000n, 6), tb("poolB", TOK, 660_000_000n, 6), tb("vault", USDC, 0n, 6), tb("vault", TOK, 100_000_000n, 6)],
    ["relayer", "vault", "poolA", "poolB"], [1e9, 1e9, 1e9, 1e9], [1e9 - 5000, 1e9, 1e9, 1e9], 1,
  );
  const p = parsePrint(buy, TOK, SOL_USD);
  assert.ok(p);
  assert.equal(p.side, "buy");
  near(p.base, 100, "both pools");
  near(p.quote, 100, "both pools' dollars");
  assert.equal(p.wallet, "vault");
  // the vault sells 100 of a token that keeps 15% of every transfer: the pool receives 85
  const sell = made(
    [tb("pool", USDC, 500_000_000n, 6), tb("pool", TOK, 900_000_000n, 6), tb("vault", USDC, 0n, 6), tb("vault", TOK, 100_000_000n, 6)],
    [tb("pool", USDC, 415_000_000n, 6), tb("pool", TOK, 985_000_000n, 6), tb("vault", USDC, 85_000_000n, 6), tb("vault", TOK, 0n, 6)],
    ["relayer", "vault", "pool"], [1e9, 1e9, 1e9], [1e9 - 5000, 1e9, 1e9], 1,
  );
  const q = parsePrint(sell, TOK, SOL_USD);
  assert.ok(q);
  assert.equal(q.side, "sell");
  near(q.base, 85, "what reached the pool");
  near(q.price, 1, "price at the pool");
});

test("a trade paid in a token we cannot value prints nothing", () => {
  // found in review: 20,000 tokens for 10,000 of a dollar token we do not list, with a 0.01 SOL tip, was priced
  // from the tip (0.000042 instead of 0.5)
  const USD1 = "SomeDo11arTokenWeDoNotList11111111111111111";
  const n = made(
    [tb("pool", USD1, 0n, 6), tb("pool", TOK, 90_000_000_000n, 6), tb("payer", USD1, 10_000_000_000n, 6)],
    [tb("pool", USD1, 10_000_000_000n, 6), tb("pool", TOK, 70_000_000_000n, 6), tb("payer", USD1, 0n, 6), tb("payer", TOK, 20_000_000_000n, 6)],
    ["payer", "pool"], [1e9, 1e9], [1e9 - 10_000_000 - 5000, 1e9],
  );
  assert.equal(parsePrint(n, TOK, SOL_USD), null);
  // the same purchase paid in SOL from the wallet is still priced by the fallback
  const paidInSol = made([tb("pool", TOK, 90_000_000_000n, 6)], [tb("pool", TOK, 70_000_000_000n, 6), tb("payer", TOK, 20_000_000_000n, 6)], ["payer", "pool"], [200e9, 1e9], [100e9 - 5000, 1e9]);
  near(parsePrint(paidInSol, TOK, SOL_USD)?.sol, 100 - 0.00203928, "SOL spent, less the rent of the new token account");
});

test("a leg at a very different price is not folded into the trade", () => {
  // a second owner nets a crumb of the token against a large dollar leg (a route passing through)
  const n = made(
    [tb("pool", USDC, 1_000_000_000n, 6), tb("pool", TOK, 500_000_000n, 6), tb("other", USDC, 0n, 6), tb("other", TOK, 1_000n, 6)],
    [tb("pool", USDC, 1_100_000_000n, 6), tb("pool", TOK, 490_000_000n, 6), tb("other", USDC, 35_000_000n, 6), tb("other", TOK, 900n, 6)],
  );
  const p = parsePrint(n, TOK, SOL_USD);
  assert.ok(p);
  near(p.quote, 100, "only the pool's dollars");
  near(p.price, 10, "price");
});

// ---------- reading the node's answers ----------

test("every fixture reads, with its version and one balance per account", () => {
  const versions: Record<string, unknown> = {};
  for (const f of ["v1-buy-usdc-pool", "v1-add-liquidity", "v1-split-two-pools", "v0-routed-through-token", "v0-curve-buy-relayed", "v1-buy-sol-pool"]) {
    const r = readRpc(load(f));
    assert.equal(r.ok, true, f);
    if (!r.ok) continue;
    versions[f] = r.version;
    assert.equal(r.n.keys.length, r.n.pre.length, f);
    assert.equal(r.n.rx, null);
  }
  assert.equal(versions["v1-buy-usdc-pool"], 1);
  assert.equal(versions["v0-routed-through-token"], 0);
  // version 0: 14 accounts in the message, 34 more loaded from address tables
  assert.equal(norm("v0-routed-through-token").keys.length, 48);
});

test("what cannot be priced says why", () => {
  const why = (x: unknown) => { const r = readRpc(x); return r.ok ? "ok" : r.why; };
  // the answer the history used to get for six swaps in seven
  assert.equal(why({ jsonrpc: "2.0", id: 3, error: { code: -32015, message: "Transaction version (1) is not supported by the requesting client." } }), "refused");
  assert.equal(why({ jsonrpc: "2.0", id: 3, error: { code: 429, message: "Too many requests" } }), "refused");
  assert.equal(why(undefined), "refused");
  assert.equal(why("busy"), "refused");
  assert.equal(why({ jsonrpc: "2.0", id: 3, result: null }), "absent");
  const failed = load("v1-buy-usdc-pool"); failed.result.meta.err = { InstructionError: [2, { Custom: 6001 }] };
  assert.equal(why(failed), "failed");
  const newer = load("v1-buy-usdc-pool"); newer.result.version = 2;
  assert.equal(why(newer), "version");
  const legacy = load("v1-buy-usdc-pool"); legacy.result.version = "legacy";
  assert.equal(why(legacy), "ok");
  const unmarked = load("v1-buy-usdc-pool"); delete unmarked.result.version;
  assert.equal(why(unmarked), "ok");
  const noMeta = load("v1-buy-usdc-pool"); noMeta.result.meta = null;
  assert.equal(why(noMeta), "shape");
  const undated = load("v1-buy-usdc-pool"); undated.result.blockTime = null;
  assert.equal(why(undated), "shape", "no block time: it cannot be placed on a chart");
  const short = load("v0-routed-through-token"); short.result.meta.loadedAddresses = { writable: [], readonly: [] };
  assert.equal(why(short), "shape", "fewer accounts than balances: indexes would point at the wrong account");
  assert.equal(ANY_TX_VERSION, 255);
});

test("a balance nobody can be credited with is left out", () => {
  const odd = load("v1-buy-usdc-pool");
  const before = norm("v1-buy-usdc-pool").preTok.length;
  odd.result.meta.preTokenBalances.push({ accountIndex: 1, mint: USDC, uiTokenAmount: { amount: "5", decimals: 6 } }, { accountIndex: 2, mint: USDC, owner: "x", uiTokenAmount: { amount: "1.5", decimals: 6 } }, { accountIndex: 3, mint: USDC, owner: "x" });
  const r = readRpc(odd);
  assert.equal(r.ok && r.n.preTok.length, before);
});

// ---------- the live stream ----------

const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function unb58(s: string, size: number): Uint8Array {
  let n = 0n;
  for (const c of s) { const i = ALPHA.indexOf(c); assert.ok(i >= 0, "base58: " + c); n = n * 58n + BigInt(i); }
  const out = new Uint8Array(size);
  for (let i = size - 1; i >= 0; i--) { out[i] = Number(n & 255n); n >>= 8n; }
  assert.equal(n, 0n, "fits in " + size + " bytes");
  return out;
}
/** the same transaction as the stream delivers it: bytes for keys and signature, strings for numbers */
function asStream(name: string, v1: boolean) {
  const r = load(name).result, m = r.meta;
  const key = (k: string) => unb58(k, 32);
  return {
    slot: String(r.slot),
    transaction: {
      signature: unb58(r.transaction.signatures[0], 64), isVote: false, index: "7",
      transaction: { signatures: [unb58(r.transaction.signatures[0], 64)], message: { header: r.transaction.message.header, accountKeys: r.transaction.message.accountKeys.map(key), versioned: r.version !== "legacy", addressTableLookups: [], ...(v1 ? { config: {} } : {}) } },
      meta: {
        err: undefined, fee: String(m.fee), preBalances: m.preBalances.map(String), postBalances: m.postBalances.map(String),
        preTokenBalances: m.preTokenBalances.map((t: any) => ({ ...t, uiTokenAmount: { ...t.uiTokenAmount, uiAmount: 0, uiAmountString: "" } })),
        postTokenBalances: m.postTokenBalances.map((t: any) => ({ ...t, uiTokenAmount: { ...t.uiTokenAmount, uiAmount: 0, uiAmountString: "" } })),
        loadedWritableAddresses: m.loadedAddresses.writable.map(key), loadedReadonlyAddresses: m.loadedAddresses.readonly.map(key),
      },
    },
  };
}

test("the live stream reads the same trade as the history, version 1 and version 0", () => {
  for (const [f, v1] of [["v1-buy-usdc-pool", true], ["v1-split-three-pools", true], ["v0-routed-through-token", false]] as const) {
    const hist = norm(f);
    const s = asStream(f, v1);
    assert.equal(geyserIsV1(s), v1, f);
    const live = fromGeyser(s, 1794393999_000);
    assert.ok(live, f);
    assert.deepEqual(live.keys, hist.keys, f + ": accounts, loaded ones last");
    assert.equal(live.sig, hist.sig);
    assert.equal(live.slot, hist.slot);
    assert.equal(live.signers, hist.signers);
    assert.deepEqual(live.pre, hist.pre);
    const a = parsePrint(live, ANTHROPIC, SOL_USD, 10), b = parsePrint(hist, ANTHROPIC, SOL_USD, 10);
    assert.ok(a && b);
    assert.deepEqual({ ...a, time: 0, rx: null }, { ...b, time: 0, rx: null }, f);
    assert.equal(a.time, 1794393999_000, "a live print is timed by when we saw it");
    assert.equal(a.rx, 1794393999_000);
  }
  const failed = asStream("v1-buy-usdc-pool", true); (failed.transaction.meta as any).err = { err: new Uint8Array([1]) };
  assert.equal(fromGeyser(failed, 1), null);
  assert.equal(fromGeyser({}, 1), null);
});

test("base58: addresses and signatures", () => {
  assert.equal(b58(new Uint8Array(32)), "11111111111111111111111111111111");
  assert.equal(b58(unb58(WSOL, 32)), WSOL);
  assert.equal(b58(unb58(USDC, 32)), USDC);
  const r = load("v1-split-through-sol").result;
  for (const k of r.transaction.message.accountKeys) assert.equal(b58(unb58(k, 32)), k);
  const sig = r.transaction.signatures[0];
  assert.equal(b58(unb58(sig, 64)), sig);
});
