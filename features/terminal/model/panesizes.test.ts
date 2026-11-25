import { test } from "node:test";
import assert from "node:assert/strict";
import { clampPane, readPanes, CHART_MIN_H, CHART_MIN_W } from "./panesizes.ts";

test("a pane stays inside its own limits", () => {
  assert.equal(clampPane("book", 50), 200); assert.equal(clampPane("book", 9999), 420);
  assert.equal(clampPane("ticket", 100), 280); assert.equal(clampPane("ticket", 333.4), 333);
  assert.equal(clampPane("blotter", 10), 96); assert.equal(clampPane("blotter", NaN), 96);
});

test("the chart keeps its least width and height whatever the panes are dragged to", () => {
  // a 1,100px row with a 320px ticket: the book may take what is left over the chart's 320
  assert.equal(clampPane("book", 420, { stageW: 1100, otherW: 320 }), 420);
  assert.equal(clampPane("book", 420, { stageW: 900, otherW: 320 }), 900 - 320 - CHART_MIN_W);
  assert.equal(clampPane("ticket", 480, { stageW: 900, otherW: 232 }), 900 - 232 - CHART_MIN_W);
  assert.equal(clampPane("blotter", 700, { columnH: 760 }), 760 - CHART_MIN_H);
  // a window too small for even the least pane: the least pane, never less
  assert.equal(clampPane("book", 300, { stageW: 600, otherW: 320 }), 200);
  assert.equal(clampPane("blotter", 300, { columnH: 200 }), 96);
});

test("what is read back from the browser is sizes and nothing else", () => {
  assert.deepEqual(readPanes('{"book":260,"ticket":360.6,"blotter":300}'), { book: 260, ticket: 361, blotter: 300 });
  assert.deepEqual(readPanes('{"book":"260","ticket":9000,"blotter":null,"x":1}'), {});
  assert.deepEqual(readPanes("not json"), {}); assert.deepEqual(readPanes(null), {}); assert.deepEqual(readPanes("[1,2]"), {});
});
