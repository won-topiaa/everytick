import test from "node:test";
import assert from "node:assert/strict";
import { flatHits, marketToOffer, PER_GROUP, tabSearch, type SearchToken } from "./tabsearch.ts";

const perps = [
  { symbol: "SOL", name: "Solana", volume: 9e8 }, { symbol: "BTC", name: "Bitcoin", volume: 5e9 }, { symbol: "ANTHROPIC", name: "Anthropic", volume: 2e6 },
  { symbol: "SOLV", name: "Solv", volume: 1e9 }, { symbol: "NVDA", name: "Nvidia", volume: 4e7 }, { symbol: "MSOL", name: "Marinade SOL", volume: 3e6 },
];
const A = "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw", COPY1 = "FL1k9DjK1tk7sbcq1X5m3obn4ooeTsCg9uJLdqyQ4zPd", COPY2 = "86gZybzeMazdGvQBvuy3Wp2srQmFHkNdvG2Je69mpump";
// as /api/tokens/search?q=anthropic answered on 2026-11-11: the verified issue and two of its many copies
const tokens: SearchToken[] = [
  { mint: COPY2, symbol: "Anthropic", name: "Anthropic", verified: false, liquidity: 9635, vol24h: 245367 },
  { mint: A, symbol: "ANTHROPIC", name: "Anthropic PreStocks", verified: true, liquidity: 1036639, vol24h: 1945441 },
  { mint: COPY1, symbol: "Anthropic", name: "Anthropic official", verified: false, liquidity: 10845, vol24h: 38678 },
];
const earn = [
  { id: "r-sol", kind: "reserve" as const, symbol: "SOL", supplyApy: 0.0419, suppliedUsd: 2.03e8 }, { id: "r-usdc", kind: "reserve" as const, symbol: "USDC", supplyApy: 0.06, suppliedUsd: 5e8 },
  { id: "v-sol", kind: "vault" as const, symbol: "SOL", name: "Steakhouse SOL", supplyApy: 0.07, suppliedUsd: 3e7 },
];
const views = [{ id: "board", title: "Options board", words: "walls gamma max pain" }, { id: "earn", title: "Earn", words: "lend borrow supply vault yield kamino" }, { id: "venues", title: "Venues", words: "perp venues funding" }];
const all = { perps, tokens, earn, views };

test("groups come in a fixed order; an exact ticker leads its group", () => {
  const g = tabSearch("sol", all);
  assert.deepEqual(g.map((x) => x.title), ["Perps", "Earn"]);
  // exact, then starts-with, then contains (MSOL, and "Solana" would be the name of SOL itself)
  assert.deepEqual(g[0].hits.map((h) => (h as { symbol: string }).symbol), ["SOL", "SOLV", "MSOL"]);
  assert.deepEqual(g[1].hits.map((h) => h.key), ["earn:r-sol", "earn:v-sol"], "the larger market first");
});

test("the verified token leads; same-named unverified ones are marked copies", () => {
  const g = tabSearch("anthropic", all);
  assert.deepEqual(g.map((x) => x.title), ["Perps", "Tokens"]);
  assert.deepEqual(g[1].hits.map((h) => [h.kind, (h as { mint: string }).mint, (h as { verified?: boolean }).verified, (h as { copy?: boolean }).copy]), [
    ["token", A, true, false], ["token", COPY2, false, true], ["token", COPY1, false, true],
  ]);
  // an unverified token whose ticker nobody verified holds is not called a copy
  const own = tabSearch("frog", { ...all, tokens: [{ mint: COPY1, symbol: "FROG", name: "Frog", verified: false, liquidity: 1, vol24h: 1 }] });
  assert.equal((own[0].hits[0] as { copy: boolean }).copy, false);
});

test("an address is that token", () => {
  // not in the search results: offered by address alone
  const g = tabSearch(" " + COPY1 + " ", { ...all, tokens: [] });
  assert.deepEqual(g, [{ title: "Tokens", hits: [{ kind: "mint", key: "mint:" + COPY1, mint: COPY1 }] }]);
  // in the results: the token itself, first, and no second row for the bare address
  const known = tabSearch(A, all);
  assert.deepEqual(known[0].hits.map((h) => h.key), ["token:" + A]);
});

test("views are found by what they are for; a view named in full comes before tokens carrying the word", () => {
  const lendTokens: SearchToken[] = [{ mint: COPY1, symbol: "jlUSDC", name: "Jupiter Lend USDC", verified: true, liquidity: 1e6, vol24h: 1e6 }];
  // as it went in the browser before this rule: "lend" + Enter opened a token called "Jupiter Lend USDC"
  assert.deepEqual(tabSearch("lend", { ...all, tokens: lendTokens }).map((g) => [g.title, g.hits.map((h) => h.key)]), [["Views", ["view:earn"]], ["Tokens", ["token:" + COPY1]]]);
  assert.deepEqual(tabSearch("gamma", all)[0].hits.map((h) => h.key), ["view:board"]);
  // a word only begun: found, but after the other groups
  assert.deepEqual(tabSearch("len", { ...all, tokens: lendTokens }).map((g) => g.title), ["Tokens", "Views"]);
  // "lend" is not found inside "calendar"
  const cal = [...views, { id: "releases", title: "Releases", words: "cpi jobs fed calendar macro" }];
  assert.deepEqual(tabSearch("lend", { ...all, views: cal })[0].hits.map((h) => h.key), ["view:earn"]);
  assert.deepEqual(tabSearch("calendar", { ...all, views: cal })[0].hits.map((h) => h.key), ["view:releases"]);
  // with a perp of the same name the perp still leads
  assert.deepEqual(tabSearch("earn", { ...all, perps: [...perps, { symbol: "EARN", name: "Earn coin", volume: 1 }] }).map((g) => g.title), ["Perps", "Views"]);
});

test("limits, repeats, nothing typed, nothing found", () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ symbol: "AB" + i, name: "", volume: i }));
  const g = tabSearch("ab", { perps: many, tokens: [tokens[1], tokens[1], { ...tokens[1] }], earn: [], views: [] });
  assert.equal(g[0].hits.length, PER_GROUP);
  assert.deepEqual(g[0].hits.map((h) => (h as { symbol: string }).symbol), ["AB11", "AB10", "AB9", "AB8", "AB7"], "the most traded of equal matches");
  assert.equal(g.length, 1, "the token does not match 'ab'");
  assert.equal(tabSearch("anthropic", { perps: [], tokens: [tokens[1], tokens[1]], earn: [], views: [] })[0].hits.length, 1, "the same token twice is one row");
  assert.deepEqual(tabSearch("   ", all), []);
  assert.deepEqual(tabSearch("zzzz", all), []);
  assert.deepEqual(flatHits(tabSearch("sol", all)).map((h) => h.key), ["perp:SOL", "perp:SOLV", "perp:MSOL", "earn:r-sol", "earn:v-sol"]);
});

test("the new-tab page offers a real market, never a tab's inner name", () => {
  const listed = ["BTC", "SOL", "NVDA"];
  assert.equal(marketToOffer("NVDA", listed), "NVDA");
  assert.equal(marketToOffer("ws-nqd1bog", listed), "SOL", "a workspace tab's id");
  assert.equal(marketToOffer("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", listed), "SOL", "a token tab's mint");
  assert.equal(marketToOffer("venues", listed), "SOL");
  assert.equal(marketToOffer(null, ["BTC", "ETH"]), "BTC");
  assert.equal(marketToOffer("ws-x", []), "SOL", "markets not loaded yet");
});
