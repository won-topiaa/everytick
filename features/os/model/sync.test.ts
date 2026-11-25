import test from "node:test";
import assert from "node:assert/strict";
import { MAX_BLOCKS, agree, cleanBoard, type Kept } from "./sync.ts";
import { WIDGETS, type Workspace } from "../../workspace/model.ts";
import { tradeBoard } from "./boards.ts";

const KINDS = Object.keys(WIDGETS);
const b = (id: string, updatedAt: number, name = id): Workspace => ({ ...tradeBoard(), id: "ws-" + id, name, updatedAt });
const kept = (w: Workspace, deleted = false): Kept => ({ id: w.id, name: w.name, updatedAt: w.updatedAt, deleted, body: deleted ? null : w });

test("a real board passes through unchanged", () => {
  const w = tradeBoard(); w.widgets[0].props = { text: "levels", n: 3, on: true };
  assert.deepEqual(cleanBoard(JSON.parse(JSON.stringify(w)), KINDS), w);
});

test("what is not a board is refused, and what a board cannot hold is dropped", () => {
  const w = tradeBoard();
  for (const bad of [null, 7, [], {}, { ...w, id: "nope" }, { ...w, name: "  " }, { ...w, widgets: "x" }, { ...w, widgets: [{ ...w.widgets[0], kind: "script" }] }, { ...w, widgets: [{ ...w.widgets[0], x: 20, w: 9 }] },
    { ...w, widgets: [{ ...w.widgets[0], w: 0 }] }, { ...w, widgets: [w.widgets[0], w.widgets[0]] }, { ...w, widgets: Array.from({ length: MAX_BLOCKS + 1 }, (_, i) => ({ ...w.widgets[0], id: "k" + i })) },
    { ...w, widgets: [{ ...w.widgets[0], id: "<img>" }] }, { ...w, widgets: [{ ...w.widgets[0], props: { text: "x".repeat(4000) } }, ...Array.from({ length: 20 }, (_, i) => ({ ...w.widgets[1], id: "p" + i, props: { text: "y".repeat(3900) } }))] }]) assert.equal(cleanBoard(bad, KINDS), null);
  const got = cleanBoard({ ...w, extra: "<script>", links: { a: "NVDA", z: "x" }, template: 9, widgets: [{ ...w.widgets[0], link: "q", onload: "x", props: { text: "ok", fn: { deep: 1 }, list: [1], big: "z".repeat(5000) } }] }, KINDS)!;
  assert.deepEqual(Object.keys(got).sort(), ["createdAt", "id", "links", "name", "template", "updatedAt", "widgets"]);
  assert.deepEqual(got.links, { a: "NVDA", b: "BTC", c: "ETH", d: "HYPE" });
  assert.equal(got.template, null);
  assert.deepEqual(got.widgets[0].props, { text: "ok" });
  assert.equal(got.widgets[0].link, null);
  assert.equal("onload" in got.widgets[0], false);
});

test("the device and the account agree board by board", () => {
  const onlyHere = b("here", 10), onlyThere = b("there", 10), newerHere = b("both1", 30), olderThere = b("both1", 20, "old name"), olderHere = b("both2", 5), newerThere = b("both2", 9, "renamed elsewhere");
  const r = agree([onlyHere, newerHere, olderHere], [kept(onlyThere), kept(olderThere), kept(newerThere)]);
  assert.deepEqual(r.boards.map((x) => x.id + ":" + x.name), ["ws-here:here", "ws-both1:both1", "ws-both2:renamed elsewhere", "ws-there:there"]);
  assert.deepEqual(r.send.map((x) => x.id), ["ws-here", "ws-both1"]);
  assert.deepEqual(r.drop, []);
});

test("a board deleted on another device stays deleted, unless it was changed here afterwards", () => {
  const stale = b("gone", 10), edited = b("kept", 50);
  const r = agree([stale, edited], [kept(b("gone", 20), true), kept(b("kept", 40), true), kept(b("never", 1), true)]);
  assert.deepEqual(r.drop, ["ws-gone"]);
  assert.deepEqual(r.boards.map((x) => x.id), ["ws-kept"]);
  assert.deepEqual(r.send.map((x) => x.id), ["ws-kept"]);
});

test("a tie goes to the account; nothing is sent when both sides already agree", () => {
  const same = b("same", 7);
  const r = agree([same], [kept({ ...same, name: "account's" })]);
  assert.equal(r.boards[0].name, "account's");
  assert.deepEqual([r.send.length, r.drop.length], [0, 0]);
});
