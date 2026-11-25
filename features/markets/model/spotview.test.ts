import { test } from "node:test";
import assert from "node:assert/strict";
import { SPOT_VIEWS, spotView } from "./spotview.ts";

test("a first visit opens on the most traded; a choice is kept; nonsense is not", () => {
  assert.equal(spotView(null), "traded"); assert.equal(spotView(""), "traded"); assert.equal(spotView("launches"), "traded");
  assert.equal(spotView("pulse"), "pulse"); assert.equal(spotView("verified"), "verified");
  assert.deepEqual(SPOT_VIEWS.map((v) => v.label), ["Top traded", "Trending", "Verified", "Launches"]);
});
