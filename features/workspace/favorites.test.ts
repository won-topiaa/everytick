import { test } from "node:test";
import assert from "node:assert/strict";
import { addFav, DEFAULT_FAVS, MAX_FAVS, moveFav, readFavs, removeFav } from "./favorites.ts";

test("first visit: four starred markets; what was saved comes back clean", () => {
  assert.deepEqual(readFavs(null), DEFAULT_FAVS);
  assert.deepEqual(readFavs("not json"), DEFAULT_FAVS);
  assert.deepEqual(readFavs(JSON.stringify(["SOL", "SOL", "tk:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", 7, "<script>"])), ["SOL", "tk:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"]);
  assert.deepEqual(readFavs("[]"), []);
});
test("add, remove, reorder; a full row makes room by dropping the oldest", () => {
  assert.deepEqual(addFav(["SOL"], "NVDA"), ["SOL", "NVDA"]);
  assert.deepEqual(addFav(["SOL"], "SOL"), ["SOL"]);
  assert.deepEqual(removeFav(["SOL", "BTC"], "SOL"), ["BTC"]);
  assert.deepEqual(moveFav(["A", "B", "C"], "C", 0), ["C", "A", "B"]);
  const full = Array.from({ length: MAX_FAVS }, (_, i) => "M" + i);
  assert.deepEqual(addFav(full, "NEW").slice(-2), ["M15", "NEW"]); assert.equal(addFav(full, "NEW").length, MAX_FAVS);
});
