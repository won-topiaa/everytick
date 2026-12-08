// Measures the price-axis drag in the real chart, with deterministic local feeds (no trading services are contacted).
// For each layout (at 1280x900 a small panel, the first Trade board's chart and a large panel; a phone at 390x844)
// and stage (panel, fullscreen, restored), it presses the price axis at a quarter, half and three quarters of the
// price pane and drags the same distance down and up, by mouse on desktop and by touch on mobile. It records the
// factor applied to the price range and checks that the range keeps its centre, returns when the drag comes back to
// the press, and that a double-click (desktop) or double-tap (mobile) on the axis fits the prices again. It also
// checks the price-axis wheel (a mouse notch and a trackpad swipe) and records the time-axis drag. Run it on two
// builds and compare their OUTPUT_DIR/metrics.json to see what a change did.
//
//   node --experimental-strip-types scripts/check-price-axis-drag.mjs http://127.0.0.1:PORT OUTPUT_DIR
//
// The browser is Playwright's own Chromium, or one already running with --remote-debugging-port when CDP_URL is set.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const [origin, out] = process.argv.slice(2);
if (!/^https?:\/\/[\w.:-]+$/.test(origin) || !out) throw Error("Usage: node --experimental-strip-types scripts/check-price-axis-drag.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });
const now = 1795782000, mark = 61645, sec = 900;
const market = { symbol: "BTC", name: "Bitcoin", mark, mid: mark, oracle: mark, prev: mark / 1.01, change: .01, openInterest: 10000, volume: 1e8,
  category: "Crypto", tags: ["featured"], dp: 2, tick: .01, maxLeverage: 20, funding: .0001, fundingInterval: 3600 };
const bars = Array.from({ length: 320 }, (_, i) => {
  const price = n => mark * (1 + .004 * Math.sin(n / 14) + .002 * Math.cos(n / 3));
  const open = price(i - 1), close = price(i);
  return { time: now - (319 - i) * sec, open, high: Math.max(open, close) + 25, low: Math.min(open, close) - 25, close, baseVolume: 6, volume: 6 * close, count: 12 };
});
const layouts = [
  { kind: "desktop-compact", viewport: { width: 1280, height: 900 }, w: 8, h: 14 },
  { kind: "desktop-default", viewport: { width: 1280, height: 900 }, w: 13, h: 17 },
  { kind: "desktop-large", viewport: { width: 1280, height: 900 }, w: 24, h: 32 },
  { kind: "mobile", viewport: { width: 390, height: 844 }, w: 8, h: 14, mobile: true },
];
const presses = [.25, .5, .75], distances = [40, -40, 100, -100];
const browser = process.env.CDP_URL ? await chromium.connectOverCDP(process.env.CDP_URL) : await chromium.launch();
const results = [];
try {
  for (const { kind, viewport, w, h, mobile = false } of layouts) {
    const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 2, serviceWorkers: "block" });
    await context.addInitScript(({ now, mobile, w, h }) => {
      // every wheel step the page receives, as the browser delivered it (its px depend on the device's scale)
      window.__wheel = []; addEventListener("wheel", e => window.__wheel.push([e.deltaY, e.deltaMode]), { capture: true, passive: true });
      if (mobile) Object.defineProperty(document, "fullscreenEnabled", { value: false });
      // Every chart engine sets `drawingsVisible` in its constructor: keep a reference to each one for the readings.
      const engines = window.__priceAxisEngines = [];
      Object.defineProperty(Object.prototype, "drawingsVisible", { configurable: true, set(v) {
        Object.defineProperty(this, "drawingsVisible", { value: v, writable: true, configurable: true, enumerable: true });
        engines.push(this);
      } });
      const ws = { id: "ws-price-axis", name: "Trading", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: now * 1000, updatedAt: now * 1000,
        widgets: [{ id: "chart", kind: "chart", link: "a", x: 0, y: 0, w, h, props: { interval: 900 } }] };
      localStorage.setItem("et-ws:" + ws.id, JSON.stringify(ws));
      localStorage.setItem("os-boards", JSON.stringify([ws.id])); localStorage.setItem("os-board", ws.id); localStorage.setItem("os-phone-start", "board");
      localStorage.setItem("os-look", "night"); localStorage.setItem("et-chart-studies", "[]");
      localStorage.setItem("et-chart-rail:block", "false");
      localStorage.setItem("et-venue-guide-v1:trade", JSON.stringify({ step: 0, closed: true }));
    }, { now, mobile, w, h });
    await context.routeWebSocket("**/*", ws => ws.close());
    await context.route("**/*", async route => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (u.origin === origin && !p.startsWith("/api/")) return route.continue();
      const book = { bids: [[mark - 1, 10]], asks: [[mark + 1, 10]], mid: mark };
      if (p === "/api/live/stream") return route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify({ type: "hello", ready: true, markets: [market], market, book, trades: [] }) + "\n\n" });
      if (p.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
      const json = p === "/api/live/markets" ? { ready: true, markets: [market], rows: [] } : p === "/api/live/book" ? { book, trades: [] }
        : p.endsWith("/candles") ? { symbol: "BTC", interval: sec, cols: u.searchParams.has("before") ? encodeCandles([]) : encodeCandles(bars), more: false, feed: "trades" }
        : p.includes("releases") ? { indicators: [], schedule: [] } : p.includes("whales") ? { rows: [], whales: [] }
        : p.includes("liqmap") ? { map: [], positions: [] } : { items: [], rows: [], markets: [], venues: [] };
      return route.fulfill({ json });
    });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
    page.setDefaultTimeout(15000);
    const cdp = mobile ? await context.newCDPSession(page) : null;
    await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
    const chart = page.locator('[data-block-id="chart"]');
    await chart.locator(".sdk-crosshair").first().waitFor();
    const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    // The chart's live engine: its pane, canvas box and price range as drawn.
    const read = () => chart.evaluate(el => {
      const e = window.__priceAxisEngines.filter(x => x.alive && x.host?.isConnected && el.contains(x.host) && x.scene).at(-1);
      const s = e.scene, r = e.layers[2].getBoundingClientRect();
      return { min: s.min, max: s.max, paneBottom: s.paneBottom ?? s.h, h: s.h, w: s.w, right: s.right, x: r.x, y: r.y, bars: e.view.bars, userPrice: e.userPrice, ready: s.candles.length > 0 };
    });
    async function untilReady() {
      for (let i = 0; i < 50; i++) { const s = await read().catch(() => null); if (s?.ready && s.max > s.min) return s; await page.waitForTimeout(100); }
      throw Error(kind + ": the chart never drew candles");
    }
    const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
    async function press(x, y) { if (mobile) await touch("touchStart", x, y); else { await page.mouse.move(x, y); await page.mouse.down(); } }
    async function drag(x, y) { if (mobile) await touch("touchMove", x, y); else await page.mouse.move(x, y); await frames(); }
    async function release() { if (mobile) await touch("touchEnd"); else await page.mouse.up(); await frames(); }
    async function moveTo(x, from, to) { const steps = Math.max(1, Math.ceil(Math.abs(to - from) / 8)); for (let i = 1; i <= steps; i++) await drag(x, from + (to - from) * i / steps); }
    async function autoFit(s) {
      const x = s.x + s.right + 20, y = s.y + s.paneBottom * .5;
      if (mobile) { for (let i = 0; i < 2; i++) { await touch("touchStart", x, y); await touch("touchEnd"); await page.waitForTimeout(60); } }
      else await page.mouse.dblclick(x, y);
      await frames(); await page.waitForTimeout(150);
    }
    async function measure(stage) {
      await page.waitForTimeout(500);
      let s = await untilReady();
      // A double-click / double-tap on the axis fits the prices: every drag below starts from the auto range.
      await autoFit(s);
      const fit = await read();
      assert.equal(fit.userPrice, false, kind + " " + stage + ": auto-fit after a double-click or double-tap on the axis");
      const drags = [];
      for (const at of presses) for (const d of distances) {
        s = await read();
        const span = s.max - s.min, mid = (s.max + s.min) / 2, x = s.x + s.right + 20, y0 = s.y + s.paneBottom * at;
        await press(x, y0);
        await moveTo(x, y0, y0 + d);
        const held = await read();
        await moveTo(x, y0 + d, y0);
        const back = await read();
        await release();
        const ratio = (held.max - held.min) / span;
        drags.push({ at, y0: Math.round(y0 - s.y), d, ratio: Number(ratio.toFixed(5)) });
        assert.ok(Math.abs((held.max + held.min) / 2 - mid) < span * 1e-9, `${kind} ${stage} ${at} ${d}: the centre holds`);
        assert.ok(Math.abs(back.min - s.min) < span * 1e-9 && Math.abs(back.max - s.max) < span * 1e-9, `${kind} ${stage} ${at} ${d}: back at the press, back to the range`);
        assert.ok(d > 0 ? ratio > 1 : ratio < 1, `${kind} ${stage} ${at} ${d}: down widens, up narrows`);
        await autoFit(back);
        assert.equal((await read()).userPrice, false);
      }
      // The price-axis wheel (a phone has no wheel): one mouse notch (100 px) and a trackpad swipe (30 steps of 10 px)
      // follow how far it was scrolled, e^(0.0003 per px), so about 3% and 9% (each step used to take 10%); and a 60 px
      // time-axis drag where the time axis is on screen, which no change here touches.
      s = await read();
      let wheelRatio = null, swipeRatio = null, timeAxisBarsRatio = null;
      if (!mobile) {
        // the factor the delivered steps should make, e^(0.0003 per px), at most 120 px a step
        const expected = () => page.evaluate(h => window.__wheel.reduce((f, [d, m]) => f * Math.exp(Math.max(-120, Math.min(120, d * (m === 1 ? 33 : m === 2 ? h : 1))) * .0004), 1), s.paneBottom);
        await page.mouse.move(s.x + s.right + 20, s.y + s.paneBottom * .5);
        await page.evaluate(() => { window.__wheel = []; });
        await page.mouse.wheel(0, 100); await frames();
        const wheel = await read(), notch = await expected();
        wheelRatio = Number(((wheel.max - wheel.min) / (s.max - s.min)).toFixed(5));
        assert.ok(Math.abs(wheelRatio / notch - 1) < 1e-4 && wheelRatio < 1.05, `${kind} ${stage}: a mouse notch follows its px (${wheelRatio} vs ${notch})`);
        await autoFit(wheel);
        s = await read();
        await page.evaluate(() => { window.__wheel = []; });
        for (let i = 0; i < 30; i++) { await page.mouse.wheel(0, 10); await page.waitForTimeout(8); }
        await frames();
        const swipe = await read(), swiped = await expected();
        swipeRatio = Number(((swipe.max - swipe.min) / (s.max - s.min)).toFixed(5));
        assert.ok(Math.abs(swipeRatio / swiped - 1) < 1e-4 && swipeRatio < 1.15, `${kind} ${stage}: a trackpad swipe adds its 30 steps up (${swipeRatio} vs ${swiped}; each used to take 10%)`);
        await autoFit(swipe);
        s = await read();
      }
      const tx = s.x + s.right * .5, ty = s.y + s.h - 12;
      if (ty < viewport.height) {
        if (mobile) { await touch("touchStart", tx, ty); for (let i = 1; i <= 6; i++) await drag(tx + 10 * i, ty); await touch("touchEnd"); }
        else { await page.mouse.move(tx, ty); await page.mouse.down(); for (let i = 1; i <= 6; i++) await drag(tx + 10 * i, ty); await page.mouse.up(); }
        await frames();
        timeAxisBarsRatio = Number(((await read()).bars / s.bars).toFixed(5));
      }
      results.push({ kind, stage, paneBottom: s.paneBottom, canvas: [Math.round(s.w), Math.round(s.h)], drags, wheelRatio, swipeRatio, timeAxisBarsRatio });
      await chart.screenshot({ path: path.join(out, kind + "-" + stage + ".png"), animations: "disabled" }).catch(() => page.screenshot({ path: path.join(out, kind + "-" + stage + ".png") }));
    }
    await measure("panel");
    const expand = chart.getByRole("button", { name: "Expand chart to fullscreen" });
    if (mobile) await expand.tap(); else await expand.click();
    await chart.locator('.chart-col[data-expanded="true"]').waitFor();
    await measure("fullscreen");
    await chart.getByRole("button", { name: "Exit chart fullscreen" }).click();
    await chart.locator('.chart-col[data-expanded="true"]').waitFor({ state: "detached" });
    await measure("restored");
    assert.deepEqual(errors, []);
    await context.close();
  }
  await writeFile(path.join(out, "metrics.json"), JSON.stringify(results, null, 2));
  for (const r of results) console.log(r.kind.padEnd(16), r.stage.padEnd(10), "pane", String(r.paneBottom).padStart(4), "wheel", r.wheelRatio, "swipe", r.swipeRatio, "time", r.timeAxisBarsRatio, "|",
    r.drags.map(d => `${d.at}/${d.d > 0 ? "+" : ""}${d.d}=${d.ratio}`).join(" "));
} finally { await browser.close(); }
