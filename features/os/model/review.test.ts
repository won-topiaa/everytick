import { test } from "node:test";
import assert from "node:assert/strict";
import { changeWords, enough, fromRules, parseReview, possible, reviewPrompt, usageOf } from "./review.ts";
import { empty, note, suggestAll, suggestionWords, type BoardNow, type Habits } from "./habits.ts";
import type { WidgetKind } from "../../workspace/model.ts";

const T0 = Date.parse("2026-11-14T03:00:00Z");
const board: BoardNow = { blocks: ["chart", "book", "order"], links: { a: "SOL", b: "BTC", c: "ETH", d: "HYPE" }, chartSec: 300, used: ["a"] };
const catalogue = (["chart", "book", "order", "positions", "liq", "whales"] as WidgetKind[]).map((kind) => ({ kind, title: kind[0].toUpperCase() + kind.slice(1) }));
const goals = [{ id: "scalp", name: "Scalp", blocks: ["chart", "book", "order"] as WidgetKind[], shape: "trade" as const }];
const title = (k: WidgetKind) => catalogue.find((c) => c.kind === k)?.title || String(k);
let h: Habits = empty();
for (let i = 0; i < 4; i++) h = note(h, { kind: "order", symbol: "NVDA", leverage: i < 3 ? 20 : 3, stop: i === 0 }, T0);
h = note(h, { kind: "bar", sec: 60 }, T0);
const usage = usageOf(h, T0);
const changes = possible(board, usage, ["SOL", "BTC", "ETH", "HYPE", "NVDA"], catalogue, goals);

test("what leaves the device is counts only", () => {
  assert.deepEqual(usage, { markets: [["NVDA", 12]], blocks: [], bars: [["60", 1]], orders: 4, highLeverage: 3, noStop: 3, swaps: 0, days: 1 });
  assert.equal(enough(usage), true);
  assert.equal(enough(usageOf(empty(), T0)), false);
});

test("the possible changes are the ones this board can take", () => {
  const ids = changes.map((c) => c.id);
  assert.ok(ids.includes("add:positions") && ids.includes("add:liq") && ids.includes("add:whales"));
  assert.ok(!ids.includes("add:chart"), "a block the board has is not offered");
  assert.ok(ids.includes("group:NVDA") && !ids.includes("group:SOL"));
  assert.ok(ids.includes("bar:60") && !ids.includes("bar:300"));
  assert.ok(ids.includes("board:scalp"));
  const g = changes.find((c) => c.id === "group:NVDA");
  assert.equal(g?.do === "group" && g.group !== "a", true);
  assert.equal(possible({ ...board, chartSec: null }, usage, [], catalogue, []).some((c) => c.do === "bar"), false);
});

test("the model reads the counts, the board and the list", () => {
  const p = reviewPrompt(usage, board, changes, title, () => "what it shows", "Korean");
  assert.match(p, /^Language: Korean/);
  assert.match(p, /orders sent: 4 \(3 at 10x or more, 3 without a stop\)/);
  assert.match(p, /markets gone to \(an order counts 3\): NVDA 12/);
  assert.match(p, /The board now: Chart, Book, Order\. Groups: A SOL, B BTC, C ETH, D HYPE\. Chart opens on 5-minute bars\./);
  assert.match(p, /add:liq — add the Liq block \(what it shows\)/);
  assert.match(p, /group:NVDA — put NVDA in group D in place of HYPE/);
});

test("only what is on the list survives the model's answer", () => {
  const got = parseReview('Sure!\n[{"id":"add:positions","why":"You placed 4 orders and the board does not show them."},{"id":"add:rocket","why":"Because rockets are great fun."},{"id":"add:positions","why":"Twice the same thing here."},{"id":"group:NVDA","why":"ok"},{"id":"bar:60","why":"You chose **1-minute** bars <b>once</b>."}]', changes);
  assert.deepEqual(got.map((p) => p.change.id), ["add:positions", "bar:60"]);
  assert.equal(got[1].why, "You chose 1-minute bars once.");
});

test("an answer that is not a list is nothing, and at most three are taken", () => {
  assert.deepEqual(parseReview(null, changes), []);
  assert.deepEqual(parseReview("I would add positions.", changes), []);
  assert.deepEqual(parseReview("[oops", changes), []);
  assert.deepEqual(parseReview('{"id":"add:liq","why":"a reason long enough"}', changes), []);
  assert.deepEqual(parseReview("[]", changes), []);
  const many = JSON.stringify(["add:positions", "add:liq", "add:whales", "bar:60"].map((id) => ({ id, why: "A reason that is long enough." })));
  assert.equal(parseReview(many, changes).length, 3);
});

test("without a model the rules' own proposals are the review", () => {
  const list = suggestAll(h, board, ["SOL", "BTC", "ETH", "HYPE", "NVDA"], catalogue.map((c) => c.kind), T0);
  const got = fromRules(list, (s) => suggestionWords(s, title));
  assert.deepEqual(got.map((p) => p.change.id), ["add:positions", "add:liq", "group:NVDA"]);
  assert.match(got[0].why, /placed 4 orders/);
});

test("a change is said in words", () => {
  assert.equal(changeWords({ id: "add:liq", do: "add", block: "liq" }, title).what, "Add Liq");
  assert.match(changeWords(changes.find((c) => c.id === "group:NVDA")!, title).what, /Star NVDA in your favourites/);
  assert.match(changeWords(changes.find((c) => c.id === "board:scalp")!, title).what, /new board “Scalp”: Chart, Book, Order/);
});
