import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("chart alerts are the wallet's own, fire once per bar, once means once, and pausing re-arms", async () => {
  if (!process.execArgv.includes("--conditions=react-server")) {
    const child = spawnSync(process.execPath, ["--conditions=react-server", "--experimental-strip-types", fileURLToPath(import.meta.url)], { encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr + child.stdout);
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "et-chart-alerts-")); process.env.TG_DB = join(root, "bot.db");
  const { tgdb } = await import("../../telegram/server/db.ts");
  const db = await import("./db.ts");
  const { checkPass } = await import("./monitor.ts");
  const { readRuleSpec, ACTIVE_PER_WALLET } = await import("../chartrules.ts");
  try {
    const IV = 60, T0 = 1_700_000_040;
    const spec = (over: Record<string, unknown> = {}) => {
      const r = readRuleSpec({ symbol: "SOL", interval: IV, condition: "cross_up", check: "close", frequency: "per_bar", source: { kind: "drawing", drawingId: "d1", type: "horizontal", points: [{ time: T0, price: 100 }] }, ...over });
      if (!r.ok) throw new Error(r.error);
      return r.spec;
    };
    const armed = T0 * 1000;
    const a = db.createAlert("alice", spec(), armed);
    assert.ok(a.ok);
    assert.equal(db.createAlert("alice", spec({ note: "again" }), armed).ok, false, "the same alert twice");
    assert.equal(db.alertsOf("bob").length, 0);
    assert.equal(db.alertOf("bob", a.ok ? a.rule.id : ""), null, "another wallet cannot see it");
    assert.equal(db.deleteAlert("bob", a.ok ? a.rule.id : ""), false, "nor remove it");
    assert.equal(db.setAlertStatus("bob", a.ok ? a.rule.id : "", "paused"), null, "nor pause it");
    const id = a.ok ? a.rule.id : "";

    let bars = [{ time: T0, close: 99 }, { time: T0 + IV, close: 101 }].map((b) => ({ ...b, open: b.close, high: b.close, low: b.close, volume: 1 }));
    let now = (T0 + 2 * IV) * 1000 + 1000;
    const pass = () => checkPass({ rules: db.activeAlerts, candles: async () => bars, now: () => now });
    assert.equal(await pass(), 1);
    assert.equal(await pass(), 0, "the same bar does not fire again");
    now += 5000;
    assert.equal(await pass(), 0, "nor on a later look");
    assert.equal(db.pendingEvents().length, 1);
    assert.match(db.pendingEvents()[0].text, /SOL 1m: price crosses up the horizontal line at 100/);
    assert.equal(db.alertOf("alice", id)!.fires, 1);
    // a rule set after the bar closed does not fire on it
    const late = db.createAlert("carol", spec(), now);
    assert.ok(late.ok);
    assert.equal(await pass(), 0);

    // once: fires and is closed in the same step
    const once = db.createAlert("alice", spec({ frequency: "once", condition: "cross" }), armed);
    assert.ok(once.ok);
    assert.equal(await pass(), 1);
    assert.equal(db.alertOf("alice", once.ok ? once.rule.id : "")!.status, "triggered");
    bars = [...bars, { time: T0 + 2 * IV, close: 99, open: 99, high: 99, low: 99, volume: 1 }, { time: T0 + 3 * IV, close: 102, open: 102, high: 102, low: 102, volume: 1 }];
    now = (T0 + 4 * IV) * 1000 + 1000;
    assert.equal(await pass(), 2, "the per-bar alert fires on the new cross (alice), and carol's too; the once alert does not");
    assert.equal(db.alertOf("alice", once.ok ? once.rule.id : "")!.fires, 1);

    // paused: nothing; resumed: armed again, the old cross is history
    db.setAlertStatus("alice", id, "paused", now);
    assert.equal(db.activeAlerts().some((r) => r.id === id), false);
    const resumed = db.setAlertStatus("alice", id, "active", now + 1);
    assert.ok(resumed && resumed !== "full" && resumed.armedAt === now + 1);
    assert.equal(await pass(), 0);

    // live: the first look only notes the side; the change of side fires
    const live = db.createAlert("dave", spec({ check: "live" }), now);
    assert.ok(live.ok);
    const lid = live.ok ? live.rule.id : "";
    bars = [...bars, { time: T0 + 4 * IV, close: 99, open: 99, high: 99, low: 99, volume: 1 }];
    now = (T0 + 4 * IV) * 1000 + 10_000;
    assert.equal(await pass(), 0);
    assert.equal(db.alertOf("dave", lid)!.side, -1);
    bars[bars.length - 1] = { ...bars[bars.length - 1], close: 101 };
    now += 15_000;
    assert.equal(await pass(), 1);
    bars[bars.length - 1] = { ...bars[bars.length - 1], close: 99 };
    now += 15_000;
    await pass();
    bars[bars.length - 1] = { ...bars[bars.length - 1], close: 101 };
    now += 15_000;
    assert.equal(await pass(), 0, "a second cross in the same bar is not said again");

    // a market that cannot be read is skipped, the rule stays on
    assert.equal(await checkPass({ rules: db.activeAlerts, candles: async () => null, now: () => now }), 0);

    // a trend line that has ended is closed
    const seg = db.createAlert("erin", spec({ source: { kind: "drawing", drawingId: "t", type: "trend", points: [{ time: T0, price: 100 }, { time: T0 + IV, price: 101 }] } }), now);
    assert.ok(seg.ok);
    await pass();
    assert.equal(db.alertOf("erin", seg.ok ? seg.rule.id : "")!.status, "ended");

    // moving the drawing: same drawing only, re-armed
    assert.equal(db.moveAlertDrawing("alice", id, { kind: "drawing", drawingId: "other", type: "horizontal", points: [{ time: T0, price: 90 }], log: false }), null);
    const moved = db.moveAlertDrawing("alice", id, { kind: "drawing", drawingId: "d1", type: "horizontal", points: [{ time: T0, price: 90 }], log: false }, now + 7);
    assert.ok(moved && moved !== "full" && moved.source.kind === "drawing" && moved.source.points[0].price === 90 && moved.armedAt === now + 7);

    // deliveries are marked, removed rules take their unsent firings with them
    const pending = db.pendingEvents();
    db.markDelivery([pending[0].id], "retry");
    assert.equal(db.pendingEvents()[0].attempts, 1);
    db.markDelivery([pending[0].id], "sent");
    db.markDelivery([pending[0].id], "failed");
    assert.equal(db.eventsOf("alice").find((e) => e.id === pending[0].id)!.delivery, "sent");
    assert.equal(db.deleteAlert("dave", lid), true);
    assert.equal(db.pendingEvents().some((e) => e.ruleId === lid), false);

    // caps on what is on
    for (let i = db.alertsOf("frank").length; i < ACTIVE_PER_WALLET; i++) assert.ok(db.createAlert("frank", spec({ source: { kind: "drawing", drawingId: "f" + i, type: "horizontal", points: [{ time: T0, price: 100 + i }] } })).ok);
    assert.equal(db.createAlert("frank", spec({ source: { kind: "drawing", drawingId: "fx", type: "horizontal", points: [{ time: T0, price: 1 }] } })).ok, false);
    const ended = db.alertsOf("frank")[0];
    db.endAlert(ended.id, now);
    assert.ok(db.createAlert("frank", spec({ source: { kind: "drawing", drawingId: "fx", type: "horizontal", points: [{ time: T0, price: 1 }] } })).ok);
    assert.ok(ended.source.kind === "drawing");
    assert.equal(db.moveAlertDrawing("frank", ended.id, ended.source), "full", "an expired drawing cannot bypass the active limit when moved");
    assert.equal(db.alertOf("frank", ended.id)!.status, "ended");
  } finally { tgdb().close(); delete process.env.TG_DB; rmSync(root, { recursive: true, force: true }); }
});
