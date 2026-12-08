import { test } from "node:test";
import assert from "node:assert/strict";
import { switchable, switchRows, switchAssets, tokenTickers } from "./switch.ts";
import type { TrenchAsset } from "./trench.ts";

const a = (mint: string, symbol: string, name: string, assetClass: TrenchAsset["assetClass"]) => ({ mint, symbol, name, assetClass } as TrenchAsset);
const list = [
  a("m1", "NVDAx", "NVIDIA", "stock"),
  a("m2", "MSTRx", "MicroStrategy", "stock"),
  a("m3", "OPENAI", "OpenAI", "preipo"),
  a("m4", "AMZNx", "Amazon.com", "stock"),
  a("m5", "BONK", "Bonk", "meme"),
  a("m1", "NVDAx", "NVIDIA", "stock"),
  a("m6", "NVDAon", "NVIDIA (Ondo)", "stock"),
];

test("all supported assets, one row a mint, by tab", () => {
  assert.deepEqual(switchRows(list, "", "all", new Set()).map((x) => x.mint), ["m1", "m2", "m3", "m4", "m5", "m6"]);
  assert.deepEqual(switchRows(list, "", "preipo", new Set()).map((x) => x.mint), ["m3"]);
  assert.deepEqual(switchRows(list, "", "starred", new Set(["m4", "m5"])).map((x) => x.mint), ["m4", "m5"]);
  assert.ok(switchable({ assetClass: "stock" }) && switchable({ assetClass: "preipo" }) && switchable({ assetClass: "meme" }) && !switchable(null));
});

test("token catalog excludes equities, deduplicates and includes a deep-linked current token", () => {
  const btc = a("btc", "cbBTC", "Coinbase Wrapped BTC", "meme");
  const equities = list.filter((x) => x.assetClass !== "meme");
  const pool = switchAssets(btc, equities, [...list, a("m1", "NVDAx", "Stale pulse equity", "meme")]);
  assert.deepEqual(pool.map((x) => x.mint), ["m5", "btc"]);
  assert.deepEqual(switchRows(pool, "Coinbase", "all", new Set()).map((x) => x.mint), ["btc"]);
  assert.deepEqual(switchRows(pool, " btc ", "all", new Set()).map((x) => x.mint), ["btc"]);
  assert.deepEqual(switchRows(pool, "", "starred", new Set(["m1", "m5"])).map((x) => x.mint), ["m5"]);
  assert.deepEqual(switchAssets(list[0], equities, pool).map((x) => x.mint), ["m1", "m2", "m3", "m4", "m6"]);
});

test("token ticker strip keeps the current token, then starred tokens, then popular tokens, capped at eight", () => {
  const pool = Array.from({ length: 12 }, (_, i) => a("token" + i, "T" + i, "Token " + i, "meme"));
  assert.deepEqual(tokenTickers(pool[4], pool, new Set(["token9", "token2"])).map((x) => x.mint),
    ["token4", "token2", "token9", "token0", "token1", "token3", "token5", "token6"]);
  const refreshed = { ...pool[4], price: 10 };
  assert.equal(tokenTickers(pool[4], [refreshed], new Set())[0].price, 10);
});

test("a symbol that starts with the query first, then a name that does, then any that contain it", () => {
  assert.deepEqual(switchRows(list, "nv", "all", new Set()).map((x) => x.symbol), ["NVDAx", "NVDAon"]);
  assert.deepEqual(switchRows(list, "micro", "all", new Set()).map((x) => x.symbol), ["MSTRx"]);
  assert.deepEqual(switchRows(list, "a", "all", new Set()).map((x) => x.symbol), ["AMZNx", "NVDAx", "MSTRx", "OPENAI", "NVDAon"]);
  assert.deepEqual(switchRows(list, "zzz", "all", new Set()), []);
  assert.equal(switchRows(list, "", "all", new Set(), 2).length, 2);
});
