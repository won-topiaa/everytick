import test from "node:test";
import assert from "node:assert/strict";
import { addToStages, readStages, sortStages, stageLists, stretchScore, type PulseToken } from "./pulselist.ts";

test("a clean launch below the first page still reaches its launchpad and stage", () => {
  const rows = stageLists<PulseToken>();
  for (let i = 0; i < 80; i++) {
    addToStages(rows, { stage: "new", createdAt: i, graduatedAt: null, curve: null, vol5m: 0, vol24h: 0, risk: i < 40 ? 29 : 60 }, true);
  }
  sortStages(rows);
  assert.equal(readStages(rows, "all").fresh[0].createdAt, 79);
  assert.deepEqual(readStages(rows, "clean").fresh.map(t => t.createdAt), Array.from({length: 40}, (_, i) => 39-i));
});

test("a quiet launchpad offers its trading tokens without presenting them as new or migrated", () => {
  const rows = stageLists<PulseToken>();
  addToStages(rows, {stage: "live", createdAt: 1, graduatedAt: null, vol24h: 2000, vol5m: 0, curve: null, risk: 30}, true);
  addToStages(rows, {stage: "live", createdAt: 2, graduatedAt: null, vol24h: 400, vol5m: 0, curve: null, risk: 12}, true);
  sortStages(rows);
  assert.deepEqual(readStages(rows, "caution"), {...stageLists(), listed: rows.listed});
  assert.deepEqual(readStages(rows, "clean").listed.map(t => t.risk), [12]);
});

test("stretchScore lets high-mcap DBC/partner launches compete fairly beside on-chain curves", () => {
  const rows = stageLists<PulseToken & { name: string }>();
  addToStages(rows, { name: "pump-mid", stage: "stretch", createdAt: 1, graduatedAt: null, curve: 0.72, mcap: 45_000, vol5m: 100, vol24h: 100, risk: 20 }, false);
  addToStages(rows, { name: "dbc-hot", stage: "stretch", createdAt: 2, graduatedAt: null, curve: null, mcap: 85_000, vol5m: 5000, vol24h: 10_000, risk: 20 }, false);
  addToStages(rows, { name: "pump-top", stage: "stretch", createdAt: 3, graduatedAt: null, curve: 0.96, mcap: 65_000, vol5m: 200, vol24h: 200, risk: 20 }, false);
  sortStages(rows);
  assert.ok(stretchScore(rows.stretch[1]) > 0.72);
  assert.deepEqual(rows.stretch.map((r) => r.name), ["pump-top", "dbc-hot", "pump-mid"]);
});
