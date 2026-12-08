import { test } from "node:test";
import assert from "node:assert/strict";
import { sendsOnEnter } from "./compose.ts";

test("Ask box: Enter sends, Shift+Enter breaks the line", () => {
  assert.equal(sendsOnEnter({ key: "Enter" }), true);
  assert.equal(sendsOnEnter({ key: "Enter", metaKey: true }), true);
  assert.equal(sendsOnEnter({ key: "Enter", shiftKey: true }), false);
  assert.equal(sendsOnEnter({ key: "a" }), false);
});
test("Ask box: Enter that finishes a Korean syllable does not send", () => {
  assert.equal(sendsOnEnter({ key: "Enter", isComposing: true }), false);
  assert.equal(sendsOnEnter({ key: "Enter", keyCode: 229 }), false);
});
