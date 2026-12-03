import { test } from "node:test";
import assert from "node:assert/strict";
import { switchable, switchRows } from "./switch.ts";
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

test("shares and Pre-IPO tokens only, one row a mint, by tab", () => {
  assert.deepEqual(switchRows(list, "", "all", new Set()).map((x) => x.mint), ["m1", "m2", "m3", "m4", "m6"]);
  assert.deepEqual(switchRows(list, "", "preipo", new Set()).map((x) => x.mint), ["m3"]);
  assert.deepEqual(switchRows(list, "", "starred", new Set(["m4", "m5"])).map((x) => x.mint), ["m4", "m5"]);
  assert.ok(switchable({ assetClass: "stock" }) && switchable({ assetClass: "preipo" }) && !switchable({ assetClass: "meme" }) && !switchable(null));
});

test("a symbol that starts with the query first, then a name that does, then any that contain it", () => {
  assert.deepEqual(switchRows(list, "nv", "all", new Set()).map((x) => x.symbol), ["NVDAx", "NVDAon"]);
  assert.deepEqual(switchRows(list, "micro", "all", new Set()).map((x) => x.symbol), ["MSTRx"]);
  assert.deepEqual(switchRows(list, "a", "all", new Set()).map((x) => x.symbol), ["AMZNx", "NVDAx", "MSTRx", "OPENAI", "NVDAon"]);
  assert.deepEqual(switchRows(list, "zzz", "all", new Set()), []);
  assert.equal(switchRows(list, "", "all", new Set(), 2).length, 2);
});
