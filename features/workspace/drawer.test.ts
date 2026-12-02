import { test } from "node:test";
import assert from "node:assert/strict";
import { GROUPS, findBlocks, groupOf, step } from "./drawer.ts";
import { WIDGETS, archivedBlock, isBlock, type WidgetKind } from "./model.ts";

test("every active block is listed once, under one group, with zero archived perp blocks", () => {
  const listed = GROUPS.flatMap((g) => g.kinds);
  assert.equal(new Set(listed).size, listed.length);
  assert.deepEqual([...listed].sort(), (Object.keys(WIDGETS) as WidgetKind[]).filter(k => !archivedBlock(k)).sort());
});

test("nothing typed: the whole list in its order, or one group's", () => {
  assert.equal(findBlocks("").length, Object.keys(WIDGETS).filter(k => !archivedBlock(k)).length);
  assert.deepEqual(findBlocks("  ", "yours"), ["lego", "habits", "plan", "summary", "earn", "lpyields", "points", "referral", "note"]);
  assert.deepEqual(findBlocks("", "trade").slice(0, 3), ["chart", "order", "positions"]);
});

test("a block is found by its name, by what it shows and by what a trader calls it", () => {
  assert.equal(findBlocks("predict")[0], "predict");
  assert.equal(findBlocks("lego")[0], "lego");
  assert.equal(findBlocks("roundup")[0], "habits");
  assert.equal(findBlocks("cpi")[0], "releases");
  assert.equal(findBlocks("머니레고")[0], "lego");
  assert.ok(findBlocks("meteora").includes("lp"));
  assert.deepEqual(findBlocks("zzzz"), []);
});

test("a name that starts with what was typed comes before a block that only mentions it", () => {
  const got = findBlocks("token");
  assert.equal(got[0], "tokens");
  assert.ok(got.indexOf("token") < got.indexOf("holders"));
  assert.equal(findBlocks("wallet")[0], "wallet");
});

test("a search stays inside the chosen group", () => {
  assert.deepEqual(findBlocks("chart", "tokens"), []);
  assert.ok(findBlocks("token", "research").includes("tokenomics"));
});

test("groupOf and arrow keys", () => {
  assert.equal(groupOf("swap"), "tokens");
  assert.equal(step(0, 5, "ArrowDown"), 1);
  assert.equal(step(4, 5, "ArrowDown"), 4);
  assert.equal(step(0, 5, "ArrowUp"), 0);
  assert.equal(step(2, 5, "End"), 4);
  assert.equal(step(9, 3, "x"), 2);
  assert.equal(step(0, 0, "ArrowDown"), -1);
});

test("a kind this version does not know is not a block", () => {
  assert.equal(isBlock("chart"), true);
  assert.equal(isBlock("from-a-newer-version"), false);
  assert.equal(isBlock(undefined), false);
  assert.equal(isBlock("constructor"), false);
});

test("a block's line fits one row of the list: short, no trailing stop, no vendor named", () => {
  for (const [kind, spec] of Object.entries(WIDGETS)) {
    assert.ok(spec.blurb.length <= 64, kind + ": " + spec.blurb.length);
    assert.ok(!/[.]$/.test(spec.blurb), kind);
    assert.ok(!/ticking/i.test(spec.blurb), kind);
  }
});
