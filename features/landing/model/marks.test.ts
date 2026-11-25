import { test } from "node:test";
import assert from "node:assert/strict";
import { changeText, moved, priceText } from "./marks.ts";

test("prices as a trader reads them", () => {
  assert.equal(priceText(63889, 0), "63,889");
  assert.equal(priceText(3402.456, 2), "3,402.46");
  assert.equal(priceText(69.88, 2), "69.88");
  assert.equal(priceText(1.08234, 5), "1.0823");
  assert.equal(priceText(0.002345, 6), "0.002345");
});
test("the day's change, signed, one decimal", () => {
  assert.equal(changeText(0.0213), "+2.1%");
  assert.equal(changeText(-0.0750), "−7.5%");
  assert.equal(changeText(0.0001), "0.0%");
  assert.equal(changeText(null), "");
});
test("which way a price moved", () => {
  assert.equal(moved(undefined, 5), 0); assert.equal(moved(5, 5), 0); assert.equal(moved(5, 6), 1); assert.equal(moved(5, 4), -1);
});
