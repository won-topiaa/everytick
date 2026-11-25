import { test } from "node:test";
import assert from "node:assert/strict";
import { addAlert, alertProblem, alertWords, due, parseAlerts, pauseAlert, removeAlert, sideOf, type Alert } from "./model.ts";

const a = (id: string, symbol: string, price: number, dir: "above" | "below", active?: boolean): Alert => ({ id, symbol, price, dir, ...(active === undefined ? {} : { active }) });

test("storage is read as alerts; what is not one is dropped", () => {
  assert.deepEqual(parseAlerts(null), []); assert.deepEqual(parseAlerts("{"), []); assert.deepEqual(parseAlerts('{"a":1}'), []);
  assert.equal(parseAlerts(JSON.stringify([a("1", "SOL", 80, "above"), { id: "2", symbol: "SOL", price: -1, dir: "above" }, { id: "3", symbol: "SOL", price: 5, dir: "sideways" }, null])).length, 1);
});
test("an alert is reached when price crosses it, said once and removed; a paused one waits; a market without a price waits", () => {
  const list = [a("1", "SOL", 80, "above"), a("2", "SOL", 70, "below"), a("3", "BTC", 1, "above", false), a("4", "XYZ", 1, "above")];
  const got = due(list, (s) => (s === "SOL" ? 81 : s === "BTC" ? 100 : null));
  assert.deepEqual(got.hit.map((h) => h.alert.id), ["1"]); assert.equal(got.hit[0].price, 81);
  assert.deepEqual(got.left.map((x) => x.id), ["2", "3", "4"]);
});
test("setting one: a price, not a duplicate, not already reached; the side follows the price now", () => {
  const list = [a("1", "SOL", 80, "above")];
  assert.equal(alertProblem(list, "SOL", NaN, "above"), "Enter a price");
  assert.equal(alertProblem(list, "SOL", 80, "above"), "You already have this alert");
  assert.equal(alertProblem(list, "SOL", 70, "above", 75), "SOL is already above 70");
  assert.equal(alertProblem(list, "SOL", 90, "above", 75), null);
  assert.equal(sideOf(70, 75), "below"); assert.equal(sideOf(80, 75), "above"); assert.equal(sideOf(80, null), "above");
});
test("pause, resume, remove, words", () => {
  let list = addAlert([], a("1", "SOL", 80, "above"));
  list = pauseAlert(list, "1"); assert.equal(list[0].active, false);
  list = pauseAlert(list, "1"); assert.equal(list[0].active, true);
  assert.equal(alertWords(list[0]), "SOL above 80");
  assert.deepEqual(removeAlert(list, "1"), []);
});
