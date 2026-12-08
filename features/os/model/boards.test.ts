import test from "node:test";
import assert from "node:assert/strict";
import { intentBoard, afterDelete, boardOf, copyName, duplicate, fits, tradeBoard, marketIn, withMarket }  from "./boards.ts";
import { addedBlock, buildCoreDesk, coreDeskOfTemplate, instrumentBoard, isCoreDesk, migrateLegacyBoards, uniqueTabName } from "./boards.ts";
import { PLACES, isPlace, placeBoard, placeBoardIn, tokenBoard, tokenBoardIn, type Place } from "./boards.ts";
import { mintOf } from "../../workspace/marketid.ts";
import { TEMPLATES, WIDGETS } from "../../workspace/model.ts";

test("the opening board is the perp screen as blocks, laid out without a gap or an overlap", () => {
  const b = tradeBoard();
  assert.deepEqual(b.widgets.map((w) => w.kind), ["chart", "book", "order", "positions", "whales"]);
  assert.equal(fits(b), true);
  // the top row spans the grid; the ticket runs the board's whole height beside both rows
  assert.equal(b.widgets.filter((w) => w.y === 0).reduce((n, w) => n + w.w, 0), 24);
  const order = b.widgets.find((w) => w.kind === "order")!;
  assert.equal(order.h, Math.max(...b.widgets.map((w) => w.y + w.h)));
  // no block is under the size its own kind asks for
  for (const w of b.widgets) { assert.ok(w.w >= (WIDGETS[w.kind].minW ?? 4), w.kind + " width"); assert.ok(w.h >= (WIDGETS[w.kind].minH ?? 4), w.kind + " height"); }
  // chart, book, ticket and whales follow one market
  assert.deepEqual(b.widgets.filter((w) => w.link === "a").map((w) => w.kind), ["chart", "book", "order", "whales"]);
});

test("every template we already have fits the grid too", () => {
  for (const t of TEMPLATES) assert.equal(fits(t.build()), true, t.id);
});

test("fits says no to a block outside the grid or over another", () => {
  const b = tradeBoard();
  assert.equal(fits({ ...b, widgets: [...b.widgets, { ...b.widgets[0], id: "x" }] }), false);
  assert.equal(fits({ ...b, widgets: [{ ...b.widgets[0], x: 20 }] }), false);
});

test("a copy's name is the first one free", () => {
  assert.equal(copyName("Trade", ["Trade"]), "Trade copy");
  assert.equal(copyName("Trade", ["Trade", "trade COPY"]), "Trade copy 2");
  assert.equal(copyName("Trade copy", ["Trade", "Trade copy"]), "Trade copy 2");
  assert.equal(copyName("Trade copy 2", ["Trade copy", "Trade copy 2"]), "Trade copy 3");
});

test("a copy shares nothing with its original", () => {
  const a = tradeBoard(); a.widgets[0].props = { n: 1 };
  const b = duplicate(a, [a.name], 5);
  assert.notEqual(b.id, a.id);
  assert.equal(b.name, "Trade copy");
  assert.equal(b.createdAt, 5);
  assert.deepEqual(b.widgets.map((w) => [w.kind, w.x, w.y, w.w, w.h]), a.widgets.map((w) => [w.kind, w.x, w.y, w.w, w.h]));
  assert.equal(b.widgets.some((w) => a.widgets.some((x) => x.id === w.id)), false);
  (b.widgets[0].props as { n: number }).n = 2; b.links.a = "BTC";
  assert.equal((a.widgets[0].props as { n: number }).n, 1);
  assert.notEqual(a.links.a, "BTC");
});

test("after a board is deleted the one beside it is shown", () => {
  assert.equal(afterDelete(["a", "b", "c"], "b"), "c");
  assert.equal(afterDelete(["a", "b", "c"], "c"), "b");
  assert.equal(afterDelete(["a"], "a"), null);
  assert.equal(afterDelete(["a", "b"], "zz"), "a");
});

test("a board from a list of blocks fills its rows and fits the grid, whatever the list", () => {
  const kinds = Object.keys(WIDGETS) as (keyof typeof WIDGETS)[];
  for (const list of [["chart", "book", "order", "signals", "positions"], ["whales", "liq", "wallet", "signals"], kinds, ["note"], []] as (keyof typeof WIDGETS)[][]) {
    const b = boardOf("X", list, "BTC");
    assert.equal(fits(b), true, list.join(","));
    assert.deepEqual(b.widgets.map((w) => w.kind), list);
    // every row ends at the right edge, and blocks of a row are one height
    for (const y of new Set(b.widgets.map((w) => w.y))) { const row = b.widgets.filter((w) => w.y === y); assert.equal(Math.max(...row.map((w) => w.x + w.w)), 24); assert.equal(new Set(row.map((w) => w.h)).size, 1); }
    assert.equal(b.links.a, "BTC");
    for (const w of b.widgets) assert.equal(w.link, WIDGETS[w.kind].symbol ? "a" : null);
  }
});

test("a board shaped like the perp screen keeps that arrangement, with other blocks in its places", () => {
  const b = boardOf("SOL scalp", ["chart", "book", "order", "positions", "signals"], "SOL", "trade");
  assert.equal(fits(b), true);
  assert.deepEqual(b.widgets.map((w) => [w.kind, w.x, w.y, w.w, w.h]), tradeBoard().widgets.map((w, i) => [["chart", "book", "order", "positions", "signals"][i], w.x, w.y, w.w, w.h]));
  assert.equal(b.links.a, "SOL");
  // a list of another length is laid out by the general rule
  assert.equal(fits(boardOf("X", ["chart", "book"], undefined, "trade")), true);
});

test("a market in the address is a ticker and nothing else", () => {
  assert.equal(marketIn("nvda"), "NVDA");
  assert.equal(marketIn(" SOL "), "SOL");
  assert.equal(marketIn("1000BONK"), "1000BONK");
  for (const bad of [null, undefined, "", "SOL-PERP", "a b", "<script>", "X".repeat(16), "../etc"]) assert.equal(marketIn(bad), null, String(bad));
});

test("a link to a market moves the board on screen to it and keeps the trader's arrangement", () => {
  const board = tradeBoard();
  const moved = withMarket(board, "NVDA", 5)!;
  assert.equal(moved.links.a, "NVDA");
  assert.equal(moved.id, board.id);
  assert.deepEqual(moved.widgets, board.widgets);
  assert.deepEqual({ b: moved.links.b, c: moved.links.c, d: moved.links.d }, { b: board.links.b, c: board.links.c, d: board.links.d });
  // already on it: nothing changes, nothing is saved again
  assert.equal(withMarket(moved, "NVDA"), moved);
});

test("a board that follows no market is left alone: the market opens elsewhere", () => {
  const board = tradeBoard();
  const loose = { ...board, widgets: board.widgets.map((w) => ({ ...w, link: null })) };
  assert.equal(withMarket(loose, "NVDA"), null);
  assert.equal(withMarket({ ...board, widgets: [] }, "NVDA"), null);
});

test("a token's board: every block follows group A, which is on the token, and the board fits the grid", () => {
  const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const b = tokenBoard(JUP, "JUP");
  assert.equal(mintOf(b.links.a), JUP);
  assert.equal(b.template, "os-token");
  assert.ok(b.widgets.every((w) => w.link === "a"));
  assert.deepEqual(b.widgets.map((w) => w.kind), ["chart", "read", "pools", "order", "holders", "about", "talk"]);
  assert.equal(fits(b), true);
  for (const w of b.widgets) { assert.ok(w.w >= (WIDGETS[w.kind].minW ?? 4), w.kind); assert.ok(w.h >= (WIDGETS[w.kind].minH ?? 4), w.kind); }
});

test("a token opens on the token board on screen, else on the one there is, else a new one is made", () => {
  const boards = [{ id: "a", template: "os-trade" }, { id: "b", template: "os-token" }, { id: "c", template: "os-token" }];
  assert.equal(tokenBoardIn(boards, "c"), "c");
  assert.equal(tokenBoardIn(boards, "a"), "b");
  assert.equal(tokenBoardIn([{ id: "a", template: null }], "a"), null);
});

test("each place of the product is a board that fits the grid, made of blocks this version has", () => {
  for (const place of Object.keys(PLACES) as Place[]) {
    const b = placeBoard(place);
    assert.equal(b.name, PLACES[place].name); assert.equal(b.template, "os-" + place);
    assert.ok(b.widgets.length >= 2, place);
    assert.equal(fits(b), true, place + " fits");
    for (const w of b.widgets) { assert.ok(WIDGETS[w.kind], place + " " + w.kind); assert.ok(w.w >= (WIDGETS[w.kind].minW ?? 4) && w.h >= (WIDGETS[w.kind].minH ?? 4), place + " " + w.kind + " size"); }
  }
  assert.equal(isPlace("home"), true); assert.equal(isPlace("trade"), false); assert.equal(isPlace("constructor"), false);
  assert.equal(placeBoardIn([{ id: "a", template: "os-trade" }, { id: "b", template: "os-stocks" }], "stocks"), "b");
  assert.equal(placeBoardIn([{ id: "a", template: "os-trade" }], "home"), null);
});

test("the Stocks board buys shares: a ticket on the company the chart shows, and no perp block", () => {
  const b = placeBoard("stocks");
  const order = b.widgets.find((w) => w.kind === "order"), chart = b.widgets.find((w) => w.kind === "chart");
  assert.ok(order && chart && order.link === chart.link, "the ticket follows the chart's company");
  assert.ok(!b.widgets.some((w) => w.kind === "positions" || w.kind === "book" || w.kind === "funding"), "no perp blocks");
});

test("an intent's board: the plan first, the chart, the ticket when a perp waits to be signed, each leg's block", () => {
  const b = intentBoard({ name: "SOL neutral · funding", planId: "p1", asset: "SOL", perp: true, earn: false, neutral: true });
  assert.equal(b.name, "SOL neutral · funding"); assert.equal(b.links.a, "SOL");
  assert.deepEqual(b.widgets.map((w) => w.kind), ["plan", "chart", "order", "positions", "funding", "talk"]);
  assert.deepEqual(b.widgets[0].props, { planId: "p1" });
  for (const w of b.widgets) assert.ok(w.x >= 0 && w.x + w.w <= 24, w.kind + " fits the grid");
  const usd = intentBoard({ name: "Dollars ≥ 8%", planId: "p2", asset: "USD", perp: false, earn: true, neutral: false });
  assert.deepEqual(usd.widgets.map((w) => w.kind), ["plan", "earn"]);
});

test("the block a change just added is named, and nothing else is taken for one", () => {
  const b = tradeBoard();
  const one = { ...b, widgets: [...b.widgets, { id: "new1", kind: "agent" as const, x: 0, y: 99, w: 4, h: 6, link: null }] };
  assert.deepEqual(addedBlock(b, one), { id: "new1", kind: "agent" });
  assert.equal(addedBlock(b, b), null, "no change");
  assert.equal(addedBlock(one, b), null, "a block closed");
  assert.equal(addedBlock(b, { ...b, widgets: b.widgets.map((w, i) => (i ? w : { ...w, x: w.x + 1 })) }), null, "a block moved");
  assert.equal(addedBlock({ ...b, id: "other" }, one), null, "another board came on screen");
  assert.equal(addedBlock(null, one), null, "the first sight of a board");
  assert.equal(addedBlock({ ...b, widgets: [] }, b), null, "a whole template arrived at once");
});

test("opening a trading instrument preserves the product and pinned panels", () => {
  const spot = tokenBoard("So11111111111111111111111111111111111111112");
  const stock = placeBoard("stocks"), perp = tradeBoard(), home = placeBoard("home");
  assert.equal(instrumentBoard([spot, stock, home, perp], "perp", "NVDA").id, perp.id);
  assert.equal(instrumentBoard([perp, stock], "stock", "NVDA").id, stock.id);
  const next = instrumentBoard([home, spot], "perp", "ETH");
  assert.equal(next.template, "os-trade"); assert.equal(next.links.a, "ETH"); assert.equal(spot.links.a.includes("So1111"), true);
  const pinned = {...perp, widgets:perp.widgets.map(w => w.kind === "order" ? {...w, link:null, symbol:"BTC"} : w)};
  assert.notEqual(instrumentBoard([pinned], "perp", "SOL").id, pinned.id);
  assert.equal(pinned.widgets.find(w => w.kind === "order")?.symbol, "BTC");
});

test("legacy auto-spawned place boards migrate cleanly into core desks while keeping custom user tabs", () => {
  const tradeOld = { ...tradeBoard(), links: { a: "BTC", b: "BTC", c: "ETH", d: "HYPE" }, updatedAt: 10 };
  const tradeActive = { ...tradeBoard(), links: { a: "SOL", b: "BTC", c: "ETH", d: "HYPE" }, updatedAt: 20 };
  const home = placeBoard("home");
  const predict1 = { ...placeBoard("predict"), updatedAt: 5 };
  const predict2 = { ...placeBoard("predict"), updatedAt: 30 };
  const spotAuto = placeBoard("spot");
  const earnAuto = placeBoard("earn");
  const customScalp = { ...tradeBoard(), name: "HYPE Scalp" };
  const untitled = { ...tradeBoard(), name: "Untitled", template: null };

  const migrated = migrateLegacyBoards(
    [earnAuto, predict1, spotAuto, home, predict2, tradeOld, tradeActive, customScalp, untitled],
    tradeActive.id,
  );

  assert.equal(migrated.desks.perps?.id, tradeActive.id);
  assert.equal(migrated.desks.perps?.links.a, "SOL");
  assert.equal(migrated.desks.home?.id, home.id);
  assert.equal(migrated.desks.predict?.id, predict2.id);
  assert.equal(migrated.desks.portfolio, undefined);
  assert.deepEqual(migrated.userTabs.map((w) => w.name), ["HYPE Scalp", "Untitled"]);

  assert.equal(isCoreDesk("perps"), true);
  assert.equal(isCoreDesk("spot"), false);
  assert.equal(coreDeskOfTemplate("os-trade"), "perps");
  assert.equal(coreDeskOfTemplate("os-spot"), null);
  assert.equal(buildCoreDesk("perps").template, "os-trade");
  assert.equal(uniqueTabName("Trade", []), "Trade");
  assert.equal(uniqueTabName("Trade", ["Trade", "Trade 2"]), "Trade 3");
});
