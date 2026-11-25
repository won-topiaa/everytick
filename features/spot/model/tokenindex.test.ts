import { test } from "node:test";
import assert from "node:assert/strict";
import { TokenNameIndex } from "./tokenindex.ts";

test("registry searches by symbol, full name and individual word; rename and eviction drop stale hits", () => {
  const idx = new TokenNameIndex(), t = { id: "mint", symbol: "V", name: "Vine Coin" };
  idx.set(t);
  const find = (q: string) => idx.find(q, () => t).map(x => x.id);
  for (const q of ["v", "Vine Co", "coin"]) assert.deepEqual(find(q), ["mint"]);
  t.name = "Grape Token"; idx.set(t);
  assert.deepEqual(find("coin"), []);
  assert.deepEqual(find("tok"), ["mint"]);
  idx.delete(t.id); assert.deepEqual(find("gr"), []);
});
