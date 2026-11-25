import test from "node:test";
import assert from "node:assert/strict";
import { count, noun } from "./plural.ts";

test("one of a thing is singular; none and many are plural; thousands are grouped", () => {
  assert.equal(count(1, "holder"), "1 holder");
  assert.equal(count(0, "holder"), "0 holders");
  assert.equal(count(1204, "holder"), "1,204 holders");
  assert.equal(count(1, "launch"), "1 launch");
  assert.equal(count(23, "launch"), "23 launches");
  assert.equal(count(2, "buy"), "2 buys");
  assert.equal(noun(1, "position"), "position");
  assert.equal(noun(3, "person", "people"), "people");
});
