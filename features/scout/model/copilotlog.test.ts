import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY, count, mute, read, setOn, unmuteAll } from "./copilotlog.ts";

test("on by default; a broken store reads as the default", () => {
  assert.deepEqual(read(null), EMPTY);
  assert.deepEqual(read("{nope"), EMPTY);
  assert.equal(read('{"on":false}').on, false);
});

test("counts, mutes and the switch round-trip through the store", () => {
  let s = count(count(EMPTY, "no-stop", "shown"), "no-stop", "applied");
  s = count(s, "no-stop", "shown");
  s = mute(mute(s, "funding"), "funding");
  s = setOn(s, false);
  const back = read(JSON.stringify(s));
  assert.deepEqual(back.tally["no-stop"], { shown: 2, applied: 1, sent: 0 });
  assert.deepEqual(back.muted, ["funding"]);
  assert.equal(back.on, false);
  assert.deepEqual(unmuteAll(back).muted, []);
});
