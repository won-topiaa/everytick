import { test } from "node:test";
import assert from "node:assert/strict";
import { GRID_GAP, ROW, ROW_MIN, availableBlock, barSecFor, blank, decodeShare, encodeShare, rowFor, rowsOf, type Widget } from "./model.ts";

const board = (widgets: Partial<Widget>[]) => ({ ...blank("T"), widgets: widgets.map((w, i) => ({ id: "w" + i, kind: "book", x: 0, y: 0, w: 4, h: 4, ...w } as Widget)) });

test("the blocks of one market share the bar length of that market's chart, so they listen on one stream", () => {
  const b = board([{ kind: "chart", link: "a", props: { interval: 900 } }, { kind: "book", link: "a" }, { kind: "chart", link: "b" }, { kind: "chart", symbol: "GOLD", props: { interval: 3600 } }]);
  assert.equal(barSecFor(b, "SOL"), 900);    // group A is SOL
  assert.equal(barSecFor(b, "BTC"), 300);    // a chart that was never set is on five minutes
  assert.equal(barSecFor(b, "GOLD"), 3600);  // a chart with its own market
});

test("a market with no chart on the board: a minute, as before", () => {
  assert.equal(barSecFor(board([{ kind: "book", link: "a" }]), "SOL"), 60);
  assert.equal(barSecFor(board([{ kind: "chart", link: "a" }]), "ETH"), 60);
  assert.equal(barSecFor(board([]), "SOL"), 60);
});

test("two charts of one market: the first decides; a setting that is not a length is ignored", () => {
  assert.equal(barSecFor(board([{ kind: "chart", link: "a", props: { interval: 60 } }, { kind: "chart", link: "a", props: { interval: 3600 } }]), "SOL"), 60);
  assert.equal(barSecFor(board([{ kind: "chart", link: "a", props: { interval: "x" } }]), "SOL"), 300);
  assert.equal(barSecFor(board([{ kind: "chart", link: "a", props: { interval: -5 } }, { kind: "chart", link: "a", props: { interval: 900 } }]), "SOL"), 900);
});

test("a board is one screen: its rows fill what the window leaves under the bar", () => {
  // where the last row ends on the page: n rows, the gaps between them
  const foot = (h: number, n: number, top = 100) => top + n * rowFor(h, top, n) + (n - 1) * GRID_GAP;
  // the owner's laptop (about 650 px of page), a 14-inch one, a desktop: the trading board (25 rows), the portfolio (26)
  // and the home board (24) end on the screen, a gap above its edge and not more than a row short of it
  for (const h of [650, 756, 900]) for (const n of [24, 25, 26]) {
    assert.ok(foot(h, n) <= h - GRID_GAP + 0.01, h + "/" + n + ": " + foot(h, n));
    assert.ok(foot(h, n) > h - GRID_GAP - n * 0.1 - 0.01, h + "/" + n + " leaves room unused: " + foot(h, n));
  }
  // a large monitor keeps the rows the boards were drawn at; a very short window stops shrinking
  assert.equal(rowFor(1200, 100, 25), ROW); assert.equal(rowFor(2000, 100, 26), ROW);
  assert.equal(rowFor(400, 100, 25), ROW_MIN); assert.equal(rowFor(0, 0, 25), ROW);
  // a page of lists (Earn is 42 rows) scrolls, at the row of a 26-row board; a short board is not blown up past 22
  assert.equal(rowFor(650, 100, 42), rowFor(650, 100, 26)); assert.equal(rowFor(650, 100, 8), rowFor(650, 100, 22));
  assert.equal(rowsOf([{ y: 0, h: 17 }, { y: 17, h: 8 }, { y: 0, h: 25 }]), 25); assert.equal(rowsOf([]), 0);
});

test("old shared boards discard retired blocks and preserve unrelated blocks and their settings", () => {
  const old = board([{ kind: "agent" }, { kind: "note", props: { text: "keep" } }, { kind: "read" }, { kind: "record" }]);
  const copy = decodeShare(btoa(JSON.stringify(old)));
  assert.deepEqual(copy?.widgets, [old.widgets[1]]);
  assert.deepEqual(JSON.parse(atob(encodeShare(old))).widgets, [old.widgets[1]]);
  for (const kind of ["agent", "read", "record"]) assert.equal(availableBlock(kind), false);
  assert.equal(availableBlock("note"), true);
});

test("Predict expands the factory layout and preserves a trader's resized board", () => {
  const ws = { ...board([{ kind: "predict", x: 0, y: 0, w: 16, h: 24 }, { kind: "news", x: 16, y: 0, w: 8, h: 24 }]), template: "os-predict" };
  const copy = decodeShare(btoa(JSON.stringify(ws)));
  assert.deepEqual(copy?.widgets.map(({x,y,w,h}) => [x,y,w,h]), [[0,0,24,24],[0,24,24,8]]);
  ws.widgets[0].h = 22;
  assert.deepEqual(decodeShare(btoa(JSON.stringify(ws)))?.widgets, ws.widgets);
});

test("Spot upgrades the original 3-column factory layout into the unified explorer while preserving custom boards", () => {
  const ws = {
    ...board([
      { kind: "tokens", x: 0, y: 0, w: 6, h: 22, props: { column: "traded" } },
      { kind: "tokens", x: 6, y: 0, w: 6, h: 22, props: { column: "fresh" } },
      { kind: "tokens", x: 12, y: 0, w: 6, h: 22, props: { column: "migrated" } },
      { kind: "swap", x: 18, y: 0, w: 6, h: 12 },
      { kind: "movers", x: 18, y: 12, w: 6, h: 10 },
    ]),
    template: "os-spot",
  };
  const copy = decodeShare(btoa(JSON.stringify(ws)));
  assert.deepEqual(copy?.widgets.map(({ kind, x, y, w, h }) => [kind, x, y, w, h]), [
    ["tokens", 0, 0, 18, 24],
    ["swap", 18, 0, 6, 14],
    ["movers", 18, 14, 6, 10],
  ]);
  assert.equal(copy?.widgets[0].props?.column, "all");
  ws.widgets[0].w = 8;
  assert.equal(decodeShare(btoa(JSON.stringify(ws)))?.widgets.length, 5);
});

test("Home and Portfolio upgrade unedited factory layouts into full-width CEX desks while preserving custom boards", () => {
  const home = {
    ...board([
      { kind: "movers", x: 0, y: 0, w: 7, h: 13 },
      { kind: "tokens", x: 7, y: 0, w: 7, h: 13, props: { column: "fresh" } },
      { kind: "chart", x: 14, y: 0, w: 10, h: 13, link: "a" },
      { kind: "signals", x: 0, y: 13, w: 7, h: 11, link: "a" },
      { kind: "whales", x: 7, y: 13, w: 7, h: 11, link: "a" },
      { kind: "releases", x: 14, y: 13, w: 6, h: 11 },
      { kind: "news", x: 20, y: 13, w: 4, h: 11, link: "a" },
    ]),
    template: "os-home",
  };
  const hUp = decodeShare(btoa(JSON.stringify(home)));
  assert.deepEqual(hUp?.widgets.map(({ kind, x, y, w, h }) => [kind, x, y, w, h]), [
    ["markets", 0, 0, 24, 24],
    ["funding", 0, 24, 12, 10],
    ["releases", 12, 24, 12, 10],
  ]);
  home.widgets[0].w = 8;
  assert.equal(decodeShare(btoa(JSON.stringify(home)))?.widgets.length, 7);

  const oldTokenHome = {
    ...board([
      { kind: "tokens", x: 0, y: 0, w: 16, h: 24, props: { column: "all" } },
      { kind: "stocks", x: 16, y: 0, w: 8, h: 14 },
      { kind: "releases", x: 16, y: 14, w: 8, h: 10 },
    ]),
    template: "os-home",
  };
  const hTokenUp = decodeShare(btoa(JSON.stringify(oldTokenHome)));
  assert.deepEqual(hTokenUp?.widgets.map(({ kind, x, y, w, h }) => [kind, x, y, w, h]), [
    ["markets", 0, 0, 24, 24],
    ["funding", 0, 24, 12, 10],
    ["releases", 12, 24, 12, 10],
  ]);

  const pf = {
    ...board([
      { kind: "summary", x: 0, y: 0, w: 11, h: 14 },
      { kind: "positions", x: 11, y: 0, w: 13, h: 14 },
      { kind: "record", x: 0, y: 14, w: 10, h: 12 },
      { kind: "alerts", x: 10, y: 14, w: 6, h: 12, link: "a" },
      { kind: "funding", x: 16, y: 14, w: 8, h: 12 },
      { kind: "swap", x: 0, y: 26, w: 8, h: 12 },
    ]),
    template: "os-portfolio",
  };
  const pUp = decodeShare(btoa(JSON.stringify(pf)));
  assert.deepEqual(pUp?.widgets.map(({ kind, x, y, w, h }) => [kind, x, y, w, h]), [
    ["summary", 0, 0, 24, 24],
    ["positions", 0, 24, 16, 10],
    ["alerts", 16, 24, 8, 10],
  ]);
  pf.widgets[0].w = 12;
  assert.equal(decodeShare(btoa(JSON.stringify(pf)))?.widgets.length, 5);
});
