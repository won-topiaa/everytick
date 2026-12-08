import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * The whole path, through the real route handlers with a real session cookie, then the worker's own pass
 * (alertPass) with candles the test controls and a Telegram sender that records instead of sending.
 * Only the live market list is stood in for (it would open Phoenix sockets).
 */
test("an alert set through the API is checked by the worker, recorded once and said on Telegram, with retries", async () => {
  if (!process.execArgv.includes("--conditions=react-server")) {
    const child = spawnSync(process.execPath, ["--conditions=react-server", "--experimental-strip-types", fileURLToPath(import.meta.url)], { encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr + child.stdout);
    return;
  }
  const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
  const LIVE = "export const live = () => ({ markets: new Map([['SOL', {}]]), candles: async () => globalThis.__alertCandles || [] }); export const matchSymbol = (s) => s.trim().toUpperCase() === 'SOL' ? 'SOL' : s.trim();";
  const { registerHooks } = await import("node:module");
  registerHooks({
    resolve(spec, ctx, next) {
      if (spec === "@/features/perps/server/live") return { url: "data:text/javascript," + encodeURIComponent(LIVE), shortCircuit: true };
      const base = spec.startsWith("@/") ? join(ROOT, spec.slice(2)) : spec.startsWith(".") && ctx.parentURL?.startsWith("file:") ? fileURLToPath(new URL(spec, ctx.parentURL)) : null;
      if (base && !existsSync(base) || base && spec.startsWith("@/")) {
        const file = [base, base + ".ts", base + ".tsx", base + ".js", join(base!, "index.ts")].find((f) => f && existsSync(f) && !f.endsWith("/"));
        if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
      return next(spec, ctx);
    },
  });

  // one clock for the routes (when an alert is set or resumed) and the worker (what has closed)
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  const root = mkdtempSync(join(tmpdir(), "et-chart-flow-"));
  process.env.TG_DB = join(root, "bot.db");
  process.env.POINTS_DB = join(root, "points.db");
  const { openSession } = await import("../../points/server/db.ts");
  const { link } = await import("../../telegram/server/db.ts");
  const list = await import("../../../app/api/alerts/route.ts");
  const one = await import("../../../app/api/alerts/[id]/route.ts");
  const { alertPass } = await import("./monitor.ts");
  const { MAX_ATTEMPTS } = await import("../notify.ts");
  try {
    const alice = openSession("alice-wallet").token, bob = openSession("bob-wallet").token;
    link(7001, "alice-wallet", "alice");
    const req = (path: string, token: string | null, method = "GET", body?: unknown) => new Request("http://localhost" + path, {
      method, headers: { "content-type": "application/json", ...(token ? { cookie: "et_session=" + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const params = (id: string) => ({ params: Promise.resolve({ id }) });
    const json = async (r: Response) => ({ status: r.status, body: await r.json() as Record<string, any> });

    // signed out, or with a forged session, nothing is shown or kept
    for (const token of [null, "f".repeat(64)]) {
      const out = await json(await list.GET(req("/api/alerts", token)));
      assert.equal(out.status, 200, "a read answers signed out plainly, not as an error");
      assert.deepEqual([out.body.signedIn, out.body.alerts], [false, []]);
    }
    const IV = 60, T = Math.floor(clock / 1000 / IV) * IV;
    const bar = (time: number, close: number) => ({ time, open: close, high: close, low: close, close, volume: 1 });
    // the market's candles, for the route's check and the worker alike: the last two have not closed yet
    const candles = [90, 90, 90, 90, 90, 99, 130].map((c, i) => bar(T + (i - 5) * IV, c));
    (globalThis as { __alertCandles?: unknown }).__alertCandles = candles;
    const line = { symbol: "sol", interval: IV, condition: "cross_up", check: "close", frequency: "per_bar", source: { kind: "drawing", drawingId: "d-1", type: "horizontal", points: [{ time: T, price: 100 }] } };
    assert.equal((await list.POST(req("/api/alerts", null, "POST", line))).status, 401);

    // validated before it is kept
    assert.equal((await json(await list.POST(req("/api/alerts", alice, "POST", { ...line, source: { ...line.source, type: "box" } })))).status, 400);
    assert.equal((await json(await list.POST(req("/api/alerts", alice, "POST", { ...line, symbol: "NOPE" })))).status, 400, "a market not traded here");
    assert.equal((await json(await list.POST(req("/api/alerts", alice, "POST", { ...line, condition: "1+1" })))).status, 400, "conditions are words, never code");
    const made = await json(await list.POST(req("/api/alerts", alice, "POST", line)));
    assert.equal(made.status, 201);
    assert.equal(made.body.alert.symbol, "SOL");
    assert.equal((await list.POST(req("/api/alerts", alice, "POST", line))).status, 409, "the same alert twice");
    const ema = await json(await list.POST(req("/api/alerts", alice, "POST", {
      symbol: "SOL", interval: IV, condition: "cross_up", check: "close", frequency: "once", target: { kind: "value", value: 100 }, source: { kind: "indicator", study: "ema:3", line: 0 },
    })));
    assert.equal(ema.status, 201);
    const bobs = await json(await list.POST(req("/api/alerts", bob, "POST", line)));
    assert.equal(bobs.status, 201, "bob may watch the same line on his own");
    const indicator = (study: string, line = 0) => ({ symbol: "SOL", interval: IV, condition: "above", check: "close", frequency: "once", target: { kind: "value", value: 1 }, source: { kind: "indicator", study, line } });
    const zig = await json(await list.POST(req("/api/alerts", bob, "POST", indicator("zigzag"))));
    assert.equal(zig.status, 400);
    assert.match(zig.body.message, /ZigZag redraws/);
    const year = await json(await list.POST(req("/api/alerts", bob, "POST", indicator("year-range"))));
    assert.equal(year.status, 400, "no 52-week range on these 1m bars: refused, not left waiting");
    assert.match(year.body.message, /has no value on SOL 1m bars/);
    const lineId = made.body.alert.id as string, emaId = ema.body.alert.id as string, bobId = bobs.body.alert.id as string;

    // each wallet sees and changes only its own
    assert.deepEqual((await json(await list.GET(req("/api/alerts", bob)))).body.alerts.map((a: { id: string }) => a.id), [bobId]);
    assert.equal((await one.PATCH(req("/api/alerts/" + lineId, bob, "PATCH", { status: "paused" }), params(lineId))).status, 404);
    assert.equal((await one.DELETE(req("/api/alerts/" + lineId, bob, "DELETE"), params(lineId))).status, 404);
    assert.equal((await one.PATCH(req("/api/alerts/" + lineId, alice, "PATCH", { status: "deleted" }), params(lineId))).status, 400);

    // the worker's pass, on candles the test lays down, and a Telegram that refuses at first
    const now = (T + 2 * IV) * 1000 + 1000; // the bar at T + IV (close 130) has closed, after both alerts were set
    const sent: { chat: number; text: string }[] = [];
    let telegramUp = false, reads = 0;
    const pass = (at = now) => (clock = at, alertPass({
      candles: async (symbol, interval) => { reads++; assert.equal(symbol, "SOL"); assert.equal(interval, IV); return candles; },
      now: () => at, chatsOf: (w) => (w === "alice-wallet" ? [7001] : []), telegram: true, site: "https://everytick.test",
      say: async (chat, text) => { if (!telegramUp) return null; sent.push({ chat, text }); return { message_id: sent.length }; },
    }));

    const first = await pass();
    assert.deepEqual(first, { fired: 3, told: 0 }, "alice's line, alice's EMA, bob's line; Telegram refused alice's");
    assert.equal(reads, 1, "one read of the market for all its alerts");
    let state = (await json(await list.GET(req("/api/alerts", alice)))).body;
    assert.equal(state.telegramLinked, true);
    assert.equal(state.events.length, 2);
    assert.ok(state.events.every((e: { delivery: string }) => e.delivery === "pending"), "kept to try again");
    assert.equal(state.alerts.find((a: { id: string }) => a.id === emaId).status, "triggered", "once means once");
    const bobState = (await json(await list.GET(req("/api/alerts", bob)))).body;
    assert.equal(bobState.telegramLinked, false);
    assert.deepEqual(bobState.events.map((e: { delivery: string }) => e.delivery), ["no_telegram"], "recorded, said nowhere");

    // looking again at the same bar records nothing new; Telegram is back, alice hears both in one message
    telegramUp = true;
    assert.deepEqual(await pass(now + 15_000), { fired: 0, told: 1 });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chat, 7001);
    assert.match(sent[0].text, /^🔔 2 chart alerts/);
    assert.match(sent[0].text, /horizontal line at 100/);
    assert.match(sent[0].text, /EMA 3/);
    state = (await json(await list.GET(req("/api/alerts", alice)))).body;
    assert.deepEqual(state.events.map((e: { delivery: string }) => e.delivery), ["sent", "sent"]);
    assert.deepEqual(await pass(now + 30_000), { fired: 0, told: 0 }, "nothing is said twice");
    assert.equal(sent.length, 1);

    // paused: the next cross is not recorded; resumed: only crosses after resuming count
    assert.equal((await json(await one.PATCH(req("/api/alerts/" + lineId, alice, "PATCH", { status: "paused" }), params(lineId)))).body.alert.status, "paused");
    candles.push(bar(T + 2 * IV, 95), bar(T + 3 * IV, 105));
    const later = (T + 4 * IV) * 1000 + 1000;
    assert.equal((await pass(later)).fired, 1, "bob's only");
    assert.equal((await one.PATCH(req("/api/alerts/" + lineId, alice, "PATCH", { status: "active" }), params(lineId))).status, 200);
    assert.equal((await pass(later + 15_000)).fired, 0, "a cross before resuming does not fire");

    // a Telegram that keeps refusing is tried a few times, then given up, never in a loop
    telegramUp = false;
    candles.push(bar(T + 4 * IV, 95), bar(T + 5 * IV, 140));
    const fresh = (T + 6 * IV) * 1000 + 1000;
    assert.equal((await pass(fresh)).fired, 2);
    for (let i = 1; i < MAX_ATTEMPTS + 3; i++) await pass(fresh + i * 15_000);
    state = (await json(await list.GET(req("/api/alerts", alice)))).body;
    const newest = state.events[0];
    assert.equal(newest.delivery, "failed");
    assert.equal(newest.attempts, MAX_ATTEMPTS);
    assert.equal(sent.length, 1, "nothing more was sent");

    // removed: gone from the list and never checked again
    assert.equal((await one.DELETE(req("/api/alerts/" + lineId, alice, "DELETE"), params(lineId))).status, 200);
    assert.equal((await json(await list.GET(req("/api/alerts", alice)))).body.alerts.some((a: { id: string }) => a.id === lineId), false);
    assert.equal((await one.DELETE(req("/api/alerts/" + lineId, alice, "DELETE"), params(lineId))).status, 404);

    // Rectangles use the same authenticated storage, worker, delivery and deduplication path.
    const start = T + 20 * IV;
    clock = start * 1000;
    const rectangle = { symbol: "SOL", interval: IV, condition: "enter_exit", check: "close", frequency: "per_bar",
      source: { kind: "drawing", drawingId: "rectangle", type: "box", points: [{ time: start, price: 100 }, { time: start + 8 * IV, price: 110 }] } };
    const box = await json(await list.POST(req("/api/alerts", alice, "POST", rectangle)));
    assert.equal(box.status, 201);
    const boxId = box.body.alert.id as string;
    const once = await json(await list.POST(req("/api/alerts", alice, "POST", { ...rectangle, frequency: "once" })));
    assert.equal(once.status, 201);
    candles.splice(0, candles.length, bar(start, 90), bar(start + IV, 105));
    telegramUp = true;
    await pass((start + 2 * IV) * 1000 + 1000);
    state = (await json(await list.GET(req("/api/alerts", alice)))).body;
    const boxEvents = () => state.events.filter((e: { ruleId: string }) => e.ruleId === boxId);
    assert.equal(boxEvents().length, 1);
    assert.match(boxEvents()[0].text, /entered the rectangle/);
    assert.equal(boxEvents()[0].delivery, "sent");
    assert.equal(state.alerts.find((a: { id: string }) => a.id === once.body.alert.id).status, "triggered");
    await pass(clock + 15_000);
    state = (await json(await list.GET(req("/api/alerts", alice)))).body;
    assert.equal(boxEvents().length, 1);
    candles.push(bar(start + 2 * IV, 115));
    await pass((start + 3 * IV) * 1000 + 1000);
    state = (await json(await list.GET(req("/api/alerts", alice)))).body;
    assert.equal(boxEvents().length, 2);
    assert.match(boxEvents()[0].text, /left the rectangle/);
    const resized = { ...rectangle.source, points: [{ time: start + IV, price: 90 }, { time: start + 12 * IV, price: 120 }] };
    assert.equal((await one.PATCH(req("/api/alerts/" + boxId, alice, "PATCH", { status: "paused" }), params(boxId))).status, 200);
    assert.equal((await one.PATCH(req("/api/alerts/" + boxId, bob, "PATCH", { source: resized }), params(boxId))).status, 404);
    const moved = await json(await one.PATCH(req("/api/alerts/" + boxId, alice, "PATCH", { source: resized }), params(boxId)));
    assert.equal(moved.status, 200);
    assert.deepEqual(moved.body.alert.source.points, resized.points);
    assert.equal(moved.body.alert.armedAt, clock);
    assert.equal(moved.body.alert.status, "paused", "moving a paused rectangle does not turn it on");
    assert.equal((await one.PATCH(req("/api/alerts/" + boxId, alice, "PATCH", { status: "active" }), params(boxId))).status, 200);
    await pass(clock + 15_000);
    state = (await json(await list.GET(req("/api/alerts", alice)))).body;
    assert.equal(boxEvents().length, 2, "resizing does not turn history into a fresh crossing");
    assert.deepEqual(state.alerts.find((a: { id: string }) => a.id === boxId).source.points, resized.points, "restored from storage");
    await pass((start + 14 * IV) * 1000);
    state = (await json(await list.GET(req("/api/alerts", alice)))).body;
    assert.equal(state.alerts.find((a: { id: string }) => a.id === boxId).status, "ended");
    assert.equal(boxEvents().length, 2, "the right time edge did not create an exit event");
    assert.equal((await one.DELETE(req("/api/alerts/" + boxId, alice, "DELETE"), params(boxId))).status, 200);
  } finally {
    Date.now = realNow;
    rmSync(root, { recursive: true, force: true });
  }
});
