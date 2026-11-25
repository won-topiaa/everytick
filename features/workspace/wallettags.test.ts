import test from "node:test";
import assert from "node:assert/strict";
import { MAX_TAGS, readTags, setTag, tagOf } from "./wallettags.ts";

const A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", B = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

test("a wallet is named, renamed, and let go with an empty name", () => {
  let t = setTag([], A, "  Smart money  ", 1);
  assert.deepEqual(t, [{ address: A, name: "Smart money", at: 1 }]);
  t = setTag(t, B, "Dev", 2);
  assert.deepEqual(t.map((x) => x.name), ["Dev", "Smart money"]);
  t = setTag(t, A, "Whale 1", 3);
  assert.deepEqual(t.map((x) => x.name), ["Whale 1", "Dev"]);
  assert.equal(tagOf(t, A), "Whale 1");
  assert.equal(tagOf(setTag(t, A, "   "), A), null);
  assert.deepEqual(setTag(t, "not an address", "x"), t);
  assert.equal(setTag([], A, "x".repeat(60))[0].name.length, 24);
});

test("what is stored is made safe: bad rows, repeats and overlong lists are dropped", () => {
  assert.deepEqual(readTags(null), []);
  assert.deepEqual(readTags("{"), []);
  assert.deepEqual(readTags('{"a":1}'), []);
  const raw = JSON.stringify([{ address: A, name: "One", at: 5 }, { address: A, name: "Again" }, { address: "x", name: "bad" }, { address: B, name: "" }, null, 7]);
  assert.deepEqual(readTags(raw), [{ address: A, name: "One", at: 5 }]);
  const many = Array.from({ length: 80 }, (_, i) => ({ address: A.slice(0, 40) + String.fromCharCode(65 + (i % 26)) + (i < 26 ? "A" : i < 52 ? "B" : "C") + "aa", name: "n" + i }));
  assert.ok(readTags(JSON.stringify(many)).length <= MAX_TAGS);
});
