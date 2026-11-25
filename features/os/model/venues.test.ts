import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, VENUES, canTurnOff, firstVenue, move, readPrefs, routes, toggle, venuesOf } from "./venues.ts";

const ids = (p: ReturnType<typeof readPrefs>, k: "perps" | "spot" | "earn") => venuesOf(p, k).map((v) => v.id + (v.on ? "" : "(off)"));

test("everything we have connected is listed once, under what it is for", () => {
  assert.deepEqual(VENUES.map((v) => v.kind + ":" + v.id), ["perps:phoenix", "perps:jupiter", "perps:gmx", "spot:jupiter-swap", "earn:kamino", "earn:jupiter-lend", "earn:stake", "earn:meteora"]);
  assert.equal(new Set(VENUES.map((v) => v.id)).size, VENUES.length);
});

test("nothing stored, or something unreadable, is the defaults", () => {
  for (const raw of [null, undefined, "", "{", "7", "[]", '"x"']) assert.deepEqual(ids(readPrefs(raw), "perps"), ["phoenix", "jupiter", "gmx"]);
  assert.equal(readPrefs(null).slippagePct, "0.5");
  assert.equal(readPrefs('{"slippagePct":"9","speed":"warp"}').slippagePct, DEFAULTS.slippagePct);
  assert.equal(readPrefs('{"slippagePct":"9","speed":"warp"}').speed, "standard");
  assert.equal(readPrefs('{"slippagePct":2,"speed":"fast"}').slippagePct, "2");
});

test("a venue is turned off and on; the last one on of its kind stays on", () => {
  let p = toggle(DEFAULTS, "gmx");
  assert.deepEqual(ids(p, "perps"), ["phoenix", "jupiter", "gmx(off)"]);
  p = toggle(p, "jupiter");
  assert.equal(canTurnOff(p, "phoenix"), false);
  assert.deepEqual(toggle(p, "phoenix"), p);
  assert.deepEqual(ids(toggle(p, "gmx"), "perps"), ["phoenix", "jupiter(off)", "gmx"]);
  // spot has one venue: it cannot be turned off at all
  assert.deepEqual(toggle(DEFAULTS, "jupiter-swap"), DEFAULTS);
  assert.deepEqual(toggle(DEFAULTS, "nowhere"), DEFAULTS);
});

test("stored settings that turn a whole kind off are not believed; unknown venues are dropped", () => {
  const p = readPrefs(JSON.stringify({ off: ["phoenix", "jupiter", "gmx", "kamino", "ghost"], order: { perps: ["gmx", "ghost", "kamino", "gmx"] } }));
  assert.deepEqual(ids(p, "perps"), ["gmx", "phoenix", "jupiter"]);
  assert.deepEqual(ids(p, "earn"), ["kamino(off)", "jupiter-lend", "stake", "meteora"]);
});

test("the trader's order: a venue moves one place, never past either end, and only among its kind", () => {
  let p = move(DEFAULTS, "gmx", -1);
  assert.deepEqual(ids(p, "perps"), ["phoenix", "gmx", "jupiter"]);
  p = move(p, "gmx", -1);
  assert.deepEqual(ids(p, "perps"), ["gmx", "phoenix", "jupiter"]);
  assert.deepEqual(move(p, "gmx", -1), p);
  assert.deepEqual(move(p, "jupiter", 1), p);
  assert.deepEqual(ids(p, "earn"), ["kamino", "jupiter-lend", "stake", "meteora"]);
});

test("where an action goes first: the first venue that is on and has the market", () => {
  const p = toggle(move(DEFAULTS, "gmx", -1), "phoenix");   // phoenix(off), gmx, jupiter
  assert.equal(firstVenue(p, "perps"), "gmx");
  assert.equal(firstVenue(p, "perps", (id) => id !== "gmx"), "jupiter");
  assert.equal(firstVenue(p, "perps", () => false), null);
  assert.equal(firstVenue(DEFAULTS, "spot"), "jupiter-swap");
});

test("a market's routes: the venues that are on and list it, in the trader's order; and why there is none", () => {
  const all = () => true, onlyPhoenix = (id: string) => id === "phoenix", two = (id: string) => id !== "jupiter";
  assert.deepEqual(routes(DEFAULTS, "perps", all).venues.map((v) => v.id), ["phoenix", "jupiter", "gmx"]);
  const gmxFirst = move(move(DEFAULTS, "gmx", -1), "gmx", -1);
  assert.deepEqual(routes(gmxFirst, "perps", two).venues.map((v) => v.id), ["gmx", "phoenix"]);
  const noPhoenix = toggle(DEFAULTS, "phoenix");
  assert.deepEqual(routes(noPhoenix, "perps", all).venues.map((v) => v.id), ["jupiter", "gmx"]);
  assert.equal(routes(noPhoenix, "perps", all).why, null);
  assert.equal(routes(noPhoenix, "perps", onlyPhoenix).why, "Phoenix is turned off in Venues, and nowhere else lists this market.");
  assert.equal(routes(toggle(noPhoenix, "gmx"), "perps", two).why, "Phoenix and GMX-Solana are turned off in Venues, and nowhere else lists this market.");
  assert.equal(routes(DEFAULTS, "perps", () => false).why, "No venue we connect lists this market.");
});
