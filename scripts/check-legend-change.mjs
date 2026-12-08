// Checks the chart legend's change (owner, 28 Nov 2026): with the crosshair on a candle, the legend reads
// "O … H … L … C …" and then that candle's change from the close before it, "+0.35%" in the up colour or "-0.12%" in
// the down colour. Deterministic local feeds (no trading services are contacted); the mouse at 1280x900 hovers rising
// and falling candles, and at 390x844 (where the narrow chart already wraps the legend after "C") the change stays beside
// the close, inside the chart. Saves a picture of each.
//
//   node --experimental-strip-types scripts/check-legend-change.mjs http://127.0.0.1:PORT OUTPUT_DIR
//
// The browser is Playwright's own Chromium, or one already running with --remote-debugging-port when CDP_URL is set.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const [origin, out] = process.argv.slice(2);
if (!/^https?:\/\/[\w.:-]+$/.test(origin) || !out) throw Error("Usage: node --experimental-strip-types scripts/check-legend-change.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });
const sec = 900, now = Math.floor(1795782000 / sec) * sec, mark = 61645; // candles on 15-minute boundaries, as the chart keeps them
const market = { symbol: "BTC", name: "Bitcoin", mark, mid: mark, oracle: mark, prev: mark / 1.01, change: .01, openInterest: 10000, volume: 1e8,
  category: "Crypto", tags: ["featured"], dp: 2, tick: .01, maxLeverage: 20, funding: .0001, fundingInterval: 3600 };
// closes on a slow wave, so neighbouring candles rise and fall
const closes = Array.from({ length: 320 }, (_, i) => mark * (1 + .004 * Math.sin(i / 3)));
const bars = closes.map((close, i) => {
  const open = closes[i - 1] ?? close;
  return { time: now - (319 - i) * sec, open, high: Math.max(open, close) + 20, low: Math.min(open, close) - 20, close, baseVolume: 6, volume: 6 * close, count: 12 };
});
const expected = time => {
  const i = bars.findIndex(b => b.time === time), pct = Math.round((bars[i].close / bars[i - 1].close - 1) * 1e4) / 100;
  return (pct > 0 ? "+" : pct < 0 ? "-" : "") + Math.abs(pct).toFixed(2) + "%";
};
const layouts = [
  { kind: "desktop", viewport: { width: 1280, height: 900 }, w: 13, h: 17 },
  { kind: "mobile", viewport: { width: 390, height: 844 }, w: 8, h: 14, mobile: true },
];
const browser = process.env.CDP_URL ? await chromium.connectOverCDP(process.env.CDP_URL) : await chromium.launch();
const results = [];
try {
  for (const { kind, viewport, w, h, mobile = false } of layouts) {
    const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 2, serviceWorkers: "block", locale: "ko-KR" });
    await context.addInitScript(({ now, w, h }) => {
      const engines = window.__legendEngines = [];
      Object.defineProperty(Object.prototype, "drawingsVisible", { configurable: true, set(v) {
        Object.defineProperty(this, "drawingsVisible", { value: v, writable: true, configurable: true, enumerable: true });
        engines.push(this);
      } });
      const ws = { id: "ws-legend", name: "Trading", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: now * 1000, updatedAt: now * 1000,
        widgets: [{ id: "chart", kind: "chart", link: "a", x: 0, y: 0, w, h, props: { interval: 900 } }] };
      localStorage.setItem("et-ws:" + ws.id, JSON.stringify(ws));
      localStorage.setItem("os-boards", JSON.stringify([ws.id])); localStorage.setItem("os-board", ws.id); localStorage.setItem("os-phone-start", "board");
      localStorage.setItem("os-look", "night"); localStorage.setItem("et-chart-studies", "[]");
      localStorage.setItem("et-chart-rail:block", "true"); localStorage.setItem("et-chart-rail", "true");
      localStorage.setItem("et-venue-guide-v1:trade", JSON.stringify({ step: 0, closed: true }));
    }, { now, w, h });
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
    await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
    const chart = page.locator('[data-block-id="chart"]');
    await chart.locator(".sdk-crosshair").first().waitFor();
    const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    // the legend as shown, the candle it is on, the colours it should be in, and where the close ends (if it wrapped) and the change starts
    const read = () => chart.evaluate(el => {
      const e = window.__legendEngines.filter(x => x.alive && x.host?.isConnected && el.contains(x.host) && x.scene).at(-1), s = e.scene;
      const legend = e.legend, change = legend.querySelector(".chart-change"), r = e.layers[2].getBoundingClientRect(), box = legend.getBoundingClientRect();
      const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      const rgb = v => { const c = document.createElement("canvas").getContext("2d"); c.fillStyle = v; return c.fillStyle; };
      const candle = e.hover ? s.candles.find(c => c.time === e.hover.time) : s.candles.at(-1);
      return { ready: s.candles.length > 0, x: r.x, y: r.y, left: s.left, right: s.right, top: s.top, bottom: s.bottom, text: legend.textContent, change: change?.textContent ?? null,
        colour: change ? rgb(getComputedStyle(change).color) : null, up: rgb(css("--up")), down: rgb(css("--down")), time: candle?.time,
        closeTop: [...(legend.querySelector(".chart-close")?.getClientRects() ?? [])].at(-1)?.top, changeTop: change?.getBoundingClientRect().top, legendRight: box.right, chartRight: r.right,
        xs: s.candles.map(c => [c.time, s.xAt(c.time)]),
        pair: (() => { const d = e.buffer.data, i = d.findIndex(c => c.time === candle?.time); return i > 0 ? [d[i - 1].close, d[i].close] : null; })() };
    });
    for (let i = 0; i < 50 && !(await read().catch(() => null))?.ready; i++) await page.waitForTimeout(100);
    let s = await read();
    if (!mobile) {
      // hover candles across the plot until one rose and one fell
      const seen = { up: null, down: null };
      for (const [time, x] of s.xs) {
        if (x < s.left + 5 || x > s.right - 5 || !(time > bars[0].time && time <= now)) continue; // the fixture's candles, not the live one after them
        await page.mouse.move(s.x + x, s.y + s.top + (s.bottom - s.top) / 2);
        await frames();
        const shown = await read();
        assert.equal(shown.time, time, "the legend is on the hovered candle");
        const want = expected(time);
        assert.equal(shown.change, want, `candle ${time}: change`);
        assert.match(shown.text, /C [\d,.]+[+-]?\d+\.\d\d%$/, "the change comes right after the close");
        const sign = want.startsWith("+") ? "up" : want.startsWith("-") ? "down" : null;
        if (sign) assert.equal(shown.colour, shown[sign], `candle ${time}: ${sign} colour`);
        if (sign && !seen[sign]) {
          seen[sign] = { time, text: shown.text };
          await chart.screenshot({ path: path.join(out, `${kind}-${sign}.png`), animations: "disabled" });
        }
        if (seen.up && seen.down) break;
      }
      assert.ok(seen.up && seen.down, "found a rising and a falling candle " + JSON.stringify({ seen, candles: s.xs.length, first: s.xs[0], last: s.xs.at(-1), fixture: [bars[0].time, now], plot: [s.left, s.right] }));
      results.push({ kind, ...seen });
    } else {
      // no crosshair on a phone: the newest candle, and the legend still one line inside the chart
      // (the newest candle is the live one after the fixture: its change is on the engine's own close before it)
      const pct = Math.round((s.pair[1] / s.pair[0] - 1) * 1e4) / 100;
      assert.equal(s.change, (pct > 0 ? "+" : pct < 0 ? "-" : "") + Math.abs(pct).toFixed(2) + "%");
      await chart.screenshot({ path: path.join(out, `${kind}.png`), animations: "disabled" });
      // a phone's narrow chart already wrapped the legend after "C"; the change stays beside the close, inside the chart
      assert.ok(Math.abs(s.closeTop - s.changeTop) < 2 && s.legendRight <= s.chartRight, `beside the close, inside the chart: tops ${s.closeTop}/${s.changeTop}, right ${s.legendRight} of ${s.chartRight}`);
      results.push({ kind, newest: { time: s.time, text: s.text } });
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  await writeFile(path.join(out, "legend.json"), JSON.stringify(results, null, 2));
  for (const r of results) console.log(r.kind.padEnd(8), JSON.stringify(r));
} finally { await browser.close(); }
