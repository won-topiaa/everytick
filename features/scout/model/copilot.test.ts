import { test } from "node:test";
import assert from "node:assert/strict";
import { check, clusters, isolatedLiq, leverageFor, type Draft, type MarketIn } from "./copilot.ts";

const SOL: MarketIn = { symbol: "SOL", dp: 2, maintenance: 0.02, maxLeverage: 25, funding: 0.0012, fundingSec: 3600 };
const draft = (p: Partial<Draft> = {}): Draft => ({ side: "long", entry: 100, base: 10, leverage: 5, margin: "isolated", stop: null, reduceOnly: false, liq: null, impact: null, ...p });
const ids = (w: { id: string }[]) => w.map((x) => x.id);

test("isolated liquidation: margin less maintenance away from entry", () => {
  assert.equal(isolatedLiq(100, "long", 10, 0.02), 92);
  assert.equal(isolatedLiq(100, "short", 10, 0.02), 108);
  assert.equal(isolatedLiq(100, "long", 60, 0.02), null);
});

test("a stop past liquidation is grave, and its fix sits inside liquidation", () => {
  const w = check(draft({ leverage: 10, stop: 90 }), SOL); // liq 92
  assert.equal(w[0].id, "stop-past-liq"); assert.equal(w[0].grave, true);
  assert.equal(w[0].fix?.action.kind, "sl");
  const p = (w[0].fix!.action as { price: number }).price;
  assert.ok(p > 92 && p < 100, String(p));
  // a short's stop above its liquidation, the same
  assert.equal(check(draft({ side: "short", leverage: 10, stop: 110 }), SOL)[0].id, "stop-past-liq");
  // a stop inside liquidation is fine
  assert.ok(!ids(check(draft({ leverage: 10, stop: 95 }), SOL)).includes("stop-past-liq"));
});

test("liquidation inside the last day's range: isolated lowers leverage, cross shrinks size", () => {
  const day = { low: 93, high: 104 };
  const iso = check(draft({ leverage: 20, stop: 99 }), SOL, { day }); // liq 97 > low 93
  const r = iso.find((x) => x.id === "liq-in-range")!;
  assert.ok(r && r.grave);
  assert.equal(r.fix?.action.kind, "leverage");
  const lev = (r.fix!.action as { value: number }).value;
  assert.ok(isolatedLiq(100, "long", lev, 0.02)! < 93, "the fix's liquidation is below the day's low");
  const cross = check(draft({ leverage: 20, margin: "cross", liq: 97, stop: 99 }), SOL, { day }).find((x) => x.id === "liq-in-range")!;
  assert.equal(cross.fix?.action.kind, "size");
  // the day never reached it: nothing to say
  assert.ok(!ids(check(draft({ leverage: 5 }), SOL, { day })).includes("liq-in-range")); // liq 82
});

test("clusters group nearby liquidations of one side", () => {
  const k = clusters([{ price: 95, usd: 200_000, side: "long" }, { price: 95.2, usd: 100_000, side: "long" }, { price: 99, usd: 1e6, side: "short" }], "long");
  assert.equal(k.length, 1); assert.equal(k[0].usd, 300_000);
});

test("a pile of liquidations near the stop is named, and the stop is moved past it", () => {
  const liqs = [{ price: 95.1, usd: 900_000, side: "long" as const }, { price: 95.3, usd: 600_000, side: "long" as const }];
  const w = check(draft({ leverage: 5, stop: 95 }), SOL, { liqs });
  const c = w.find((x) => x.id === "cluster")!;
  assert.ok(c, ids(w).join());
  assert.match(c.text, /\$1\.5M of longs/);
  assert.ok((c.fix!.action as { price: number }).price < 95.1);
  // small piles are not worth a line
  assert.equal(check(draft({ stop: 95 }), SOL, { liqs: [{ price: 95.1, usd: 50_000, side: "long" }] }).length, 0);
});

test("high leverage with no stop; impact; funding against the side", () => {
  assert.ok(ids(check(draft({ leverage: 10 }), SOL)).includes("no-stop"));
  assert.ok(!ids(check(draft({ leverage: 5 }), SOL)).includes("no-stop"));
  assert.deepEqual(ids(check(draft({ impact: 0.008 }), SOL)), ["impact"]);
  const hot = { ...SOL, funding: 0.01 };
  assert.deepEqual(ids(check(draft(), hot)), ["funding"]);
  assert.deepEqual(ids(check(draft({ side: "short" }), hot)), []); // shorts are paid
});

test("never more than two, the grave first; nothing for a reduce-only or empty order", () => {
  const w = check(draft({ leverage: 20, stop: 90, impact: 0.01 }), { ...SOL, funding: 0.02 }, { day: { low: 90, high: 101 } });
  assert.equal(w.length, 2); assert.ok(w.every((x) => x.grave));
  assert.equal(check(draft({ reduceOnly: true, leverage: 20, stop: 90 }), SOL).length, 0);
  assert.equal(check(draft({ base: 0 }), SOL).length, 0);
  assert.ok(leverageFor(0.1, 0.02, 25)! <= 8);
});
