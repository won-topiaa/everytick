// Checks the indicator legend in the real chart (owner, 28 Nov 2026: the indicators in use listed on the chart, each
// moving average's value in its own colour), with deterministic local feeds (no trading services are contacted). With
// EMA 20, SMA 50, Bollinger Bands and RSI on the chart, at 1280x900 by mouse and 390x844 by touch: one row per price
// indicator with its name and inputs and each value in its plot's colour, the newest bar's values and then the
// hovered bar's, RSI's value drawn beside its pane's name, the eye hiding and showing an indicator, Settings opening its
// settings, the remove button, and folding the legend. Saves a picture of each layout.
//
//   node --experimental-strip-types scripts/check-study-legend.mjs http://127.0.0.1:PORT OUTPUT_DIR
//
// The browser is Playwright's own Chromium, or one already running with --remote-debugging-port when CDP_URL is set.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const [origin, out] = process.argv.slice(2);
if (!/^https?:\/\/[\w.:-]+$/.test(origin) || !out) throw Error("Usage: node --experimental-strip-types scripts/check-study-legend.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });
const sec = 900, now = Math.floor(1795782000 / sec) * sec, mark = 61645;
const market = { symbol: "BTC", name: "Bitcoin", mark, mid: mark, oracle: mark, prev: mark / 1.01, change: .01, openInterest: 10000, volume: 1e8,
  category: "Crypto", tags: ["featured"], dp: 2, tick: .01, maxLeverage: 20, funding: .0001, fundingInterval: 3600 };
const bars = Array.from({ length: 320 }, (_, i) => {
  const price = n => mark * (1 + .004 * Math.sin(n / 14) + .002 * Math.cos(n / 3));
  const open = price(i - 1), close = price(i);
  return { time: now - (319 - i) * sec, open, high: Math.max(open, close) + 25, low: Math.min(open, close) - 25, close, baseVolume: 6, volume: 6 * close, count: 12 };
});
const STUDIES = ["ema", "sma:50", "bb", "rsi"];
const layouts = [
  { kind: "desktop", viewport: { width: 1280, height: 900 }, w: 13, h: 17 },
  { kind: "mobile", viewport: { width: 390, height: 844 }, w: 8, h: 14, mobile: true },
];
const browser = process.env.CDP_URL ? await chromium.connectOverCDP(process.env.CDP_URL) : await chromium.launch();
const results = [];
try {
  for (const { kind, viewport, w, h, mobile = false } of layouts) {
    const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 2, serviceWorkers: "block", locale: "ko-KR" });
    await context.addInitScript(({ now, mobile, w, h, studies }) => {
      if (mobile) Object.defineProperty(document, "fullscreenEnabled", { value: false });
      const engines = window.__legendEngines = [];
      Object.defineProperty(Object.prototype, "drawingsVisible", { configurable: true, set(v) {
        Object.defineProperty(this, "drawingsVisible", { value: v, writable: true, configurable: true, enumerable: true });
        engines.push(this);
      } });
      // what is written on the crosshair layer (the pane legends), with its colour
      const texts = window.__crossTexts = [];
      const fillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
        if (this.canvas.classList.contains("sdk-crosshair")) texts.push({ text: String(text), color: String(this.fillStyle), x, y });
        return fillText.call(this, text, x, y, ...rest);
      };
      if (sessionStorage.getItem("legend-seeded")) return;
      sessionStorage.setItem("legend-seeded", "1");
      const ws = { id: "ws-legend", name: "Trading", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: now * 1000, updatedAt: now * 1000,
        widgets: [{ id: "chart", kind: "chart", link: "a", x: 0, y: 0, w, h, props: { interval: 900 } }] };
      localStorage.setItem("et-ws:" + ws.id, JSON.stringify(ws));
      localStorage.setItem("os-boards", JSON.stringify([ws.id])); localStorage.setItem("os-board", ws.id); localStorage.setItem("os-phone-start", "board");
      localStorage.setItem("os-look", "night"); localStorage.setItem("et-chart-studies", JSON.stringify(studies)); localStorage.removeItem("et-chart-legend");
      localStorage.setItem("et-chart-rail:block", "true"); localStorage.setItem("et-chart-rail", "true");
      localStorage.setItem("et-venue-guide-v1:trade", JSON.stringify({ step: 0, closed: true }));
    }, { now, mobile, w, h, studies: STUDIES });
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
    const press = async locator => { if (mobile) await locator.tap(); else await locator.click(); await frames(); };
    // the legend as shown, against what the engine computed for the same bar
    const read = () => chart.evaluate(el => {
      const e = window.__legendEngines.filter(x => x.alive && x.host?.isConnected && el.contains(x.host) && x.scene).at(-1);
      const rgb = v => { const c = document.createElement("canvas").getContext("2d"); c.fillStyle = v; return c.fillStyle; };
      const css = v => { const m = /rgba?\((\d+), (\d+), (\d+)/.exec(v); return m ? "#" + m.slice(1, 4).map(n => (+n).toString(16).padStart(2, "0")).join("") : v; };
      const data = e.buffer.data, candle = e.hover ? e.scene.candles.find(c => c.time === e.hover.time) : e.scene.candles.at(-1);
      const at = candle ? data.findIndex(c => c.time === candle.time) : -1;
      const format = v => (e.renderer.plainPrice ?? e.renderer.priceText).call(e.renderer, v);
      const rows = [...el.querySelectorAll(".chart-study")].map(r => ({
        i: Number(r.dataset.i), name: r.querySelector(".cs-name").textContent, off: r.classList.contains("off"),
        values: [...r.querySelectorAll(".cs-values b")].map(b => ({ text: b.textContent, color: css(getComputedStyle(b).color) })),
      }));
      const expected = rows.map(r => {
        const s = e.results[r.i];
        return s.lines.filter(l => !l.hidden && !["background", "none", "markers"].includes(l.style ?? "")).map(l => ({ text: l.values[at] == null ? "—" : format(l.values[at]), color: rgb(l.customColor || l.color || s.color) }));
      });
      return { ready: e.scene.candles.length > 0 && (e.results?.length ?? 0) > 0, studies: e.studies, rows, expected, at, newest: data.length - 1, fold: el.querySelector(".cs-fold")?.textContent ?? null,
        rsi: e.results.find(s => s.id === "rsi"), rect: e.layers[2].getBoundingClientRect(), scene: { left: e.scene.left, right: e.scene.right, top: e.scene.top, bottom: e.scene.bottom } };
    });
    async function until(test, what) {
      for (let i = 0; i < 60; i++) { const s = await read().catch(() => null); if (s && test(s)) return s; await page.waitForTimeout(100); }
      throw Error(`${kind}: ${what} ` + JSON.stringify((await read()).rows));
    }
    // 1. a row per price indicator, values in each plot's colour, on the newest bar
    let s = await until(s => s.ready && s.rows.length === 3 && s.rows.every(r => r.values.every(v => v.text !== "")), "three legend rows");
    assert.deepEqual(s.rows.map(r => r.name), ["EMA 20 close", "SMA 50 close", "Bollinger Bands 20 close 2"]);
    assert.deepEqual(s.rows.map(r => r.values), s.expected, `${kind}: newest bar`);
    assert.notEqual(s.rows[0].values[0].color, s.rows[1].values[0].color, "EMA and SMA in their own colours");
    // RSI's value beside its pane's name
    const rsiNow = s.rsi.lines[0].values[s.at];
    let drawn = [];
    for (let i = 0; i < 30 && !drawn.some(t => t.text === rsiNow.toFixed(2)); i++) { await page.waitForTimeout(100); drawn = await page.evaluate(() => window.__crossTexts.slice(-20)); }
    assert.ok(drawn.some(t => t.text === rsiNow.toFixed(2)), `${kind}: RSI ${rsiNow.toFixed(2)} in its pane: ${JSON.stringify(drawn)}`);
    if (!mobile) {
      // 2. the hovered bar's values
      const x = s.rect.x + s.scene.left + (s.scene.right - s.scene.left) * .3, y = s.rect.y + s.scene.top + (s.scene.bottom - s.scene.top) / 2;
      await page.mouse.move(x, y); await frames();
      s = await read();
      assert.ok(s.at > 0 && s.at < s.newest, `hovering an earlier bar (${s.at} of ${s.newest})`);
      assert.deepEqual(s.rows.map(r => r.values), s.expected, `${kind}: hovered bar`);
      await page.mouse.move(x, y + 400).catch(() => {});
    }
    await chart.screenshot({ path: path.join(out, `${kind}-legend.png`), animations: "disabled" });
    // 3. the eye: hide EMA, then show it again
    const ema = chart.locator(".chart-study").first();
    if (mobile) await ema.locator(".cs-name").tap(); else await ema.hover();
    await press(ema.getByRole("button", { name: "Hide EMA 20 close" }));
    s = await until(s => s.rows[0]?.off === true, "EMA hidden");
    assert.deepEqual(s.rows[0].values, []);
    assert.match(s.studies[0], /"hidden":true/);
    await chart.screenshot({ path: path.join(out, `${kind}-hidden.png`), animations: "disabled" });
    await press(chart.locator(".chart-study").first().getByRole("button", { name: "Show EMA 20 close" }));
    s = await until(s => s.rows[0]?.off === false && s.rows[0].values.length === 1, "EMA shown");
    // 4. settings opens that indicator's settings
    const sma = chart.locator(".chart-study").nth(1);
    if (mobile) await sma.locator(".cs-name").tap(); else await sma.hover();
    await press(sma.getByRole("button", { name: "Settings for SMA 50 close" }));
    await page.getByRole("button", { name: "Save settings" }).waitFor();
    assert.match(await page.locator(".study-settings strong").first().innerText(), /^SMA · instance 2/);
    await press(page.getByRole("button", { name: "Cancel" }));
    await page.keyboard.press("Escape").catch(() => {});
    await press(chart.getByRole("button", { name: /^Indicators \(4\)/ })); // close the menu
    // 5. remove Bollinger Bands
    const bb = chart.locator(".chart-study").nth(2);
    if (mobile) await bb.locator(".cs-name").tap(); else await bb.hover();
    await press(bb.getByRole("button", { name: "Remove Bollinger Bands 20 close 2" }));
    s = await until(s => s.rows.length === 2 && s.studies.length === 3, "Bollinger removed");
    // 6. fold and unfold the legend
    await press(chart.getByRole("button", { name: "Hide the indicators in the legend" }));
    s = await until(s => s.rows.length === 0 && s.fold === "2", "folded");
    await press(chart.getByRole("button", { name: "Show the 2 indicators in the legend" }));
    s = await until(s => s.rows.length === 2, "unfolded");
    assert.deepEqual(errors, []);
    results.push({ kind, rows: s.rows.map(r => ({ name: r.name, values: r.values })) });
    await context.close();
  }
  await writeFile(path.join(out, "study-legend.json"), JSON.stringify(results, null, 2));
  for (const r of results) console.log(r.kind.padEnd(8), r.rows.map(x => `${x.name}: ${x.values.map(v => v.text + " " + v.color).join(", ")}`).join(" | "));
} finally { await browser.close(); }
