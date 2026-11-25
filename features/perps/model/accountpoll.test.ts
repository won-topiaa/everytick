import { test } from "node:test";
import assert from "node:assert/strict";
import { AFTER_ACTION_MS, nextReadIn } from "./accountpoll.ts";

test("on screen every 3 s; hidden every 30 s", () => {
  assert.equal(nextReadIn({ visible: true, failures: 0 }), 3000);
  assert.equal(nextReadIn({ visible: false, failures: 0 }), 30_000);
  assert.equal(nextReadIn({ visible: false, failures: 5 }), 30_000);
});
test("failures back off to 15 s and no further", () => {
  assert.equal(nextReadIn({ visible: true, failures: 1 }), 6000);
  assert.equal(nextReadIn({ visible: true, failures: 2 }), 12_000);
  assert.equal(nextReadIn({ visible: true, failures: 3 }), 15_000);
  assert.equal(nextReadIn({ visible: true, failures: 40 }), 15_000);
});
test("after an action: at once, then three more inside five seconds", () => {
  assert.deepEqual([...AFTER_ACTION_MS], [0, 600, 2000, 5000]);
});
