// Checks line widths in the real chart (owner, 28 Nov 2026), with deterministic local feeds (no trading services are
// contacted): a saved trend line is selected and set to 4 px from the selected drawing's toolbar (its painted thickness
// is measured on the drawings canvas), then back to Auto; and an EMA on the chart is set to 3 px from the width beside
// it in Indicators › On chart, and back to Auto. By mouse at 1280x900 (panel and fullscreen) and touch at 390x844.
//
//   node --experimental-strip-types scripts/check-line-width.mjs http://127.0.0.1:PORT OUTPUT_DIR
//
// The browser is Playwright's own Chromium, or one already running with --remote-debugging-port when CDP_URL is set.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const [origin, out] = process.argv.slice(2);
if (!/^https?:\/\/[\w.:-]+$/.test(origin) || !out) throw Error("Usage: node --experimental-strip-types scripts/check-line-width.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });
const sec = 900, now = Math.floor(1795782000 / sec) * sec, mark = 61645;
const market = { symbol: "BTC", name: "Bitcoin", mark, mid: mark, oracle: mark, prev: mark / 1.01, change: .01, openInterest: 10000, volume: 1e8,
  category: "Crypto", tags: ["featured"], dp: 2, tick: .01, maxLeverage: 20, funding: .0001, fundingInterval: 3600 };
const bars = Array.from({ length: 320 }, (_, i) => {
  const price = n => mark * (1 + .004 * Math.sin(n / 14) + .002 * Math.cos(n / 3));
  const open = price(i - 1), close = price(i);
  return { time: now - (319 - i) * sec, open, high: Math.max(open, close) + 25, low: Math.min(open, close) - 25, close, baseVolume: 6, volume: 6 * close, count: 12 };
});
const trend = { id: "wide-trend", type: "trend", points: [], locked: false, text: "", color: "#CFA05A" };
const layouts = [
  { kind: "desktop", viewport: { width: 1280, height: 900 }, w: 13, h: 17 },
  { kind: "mobile", viewport: { width: 390, height: 844 }, w: 8, h: 14, mobile: true },
];
const browser = process.env.CDP_URL ? await chromium.connectOverCDP(process.env.CDP_URL) : await chromium.launch();
const results = [];
try {
  for (const { kind, viewport, w, h, mobile = false } of layouts) {
    const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 2, serviceWorkers: "block", locale: "ko-KR" });
    await context.addInitScript(({ now, mobile, w, h }) => {
      if (mobile) Object.defineProperty(document, "fullscreenEnabled", { value: false });
      const engines = window.__widthEngines = [];
      Object.defineProperty(Object.prototype, "drawingsVisible", { configurable: true, set(v) {
        Object.defineProperty(this, "drawingsVisible", { value: v, writable: true, configurable: true, enumerable: true });
        engines.push(this);
      } });
      if (sessionStorage.getItem("width-seeded")) return; // a reload keeps what the chart saved
      sessionStorage.setItem("width-seeded", "1");
      const ws = { id: "ws-width", name: "Trading", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: now * 1000, updatedAt: now * 1000,
        widgets: [{ id: "chart", kind: "chart", link: "a", x: 0, y: 0, w, h, props: { interval: 900 } }] };
      localStorage.setItem("et-ws:" + ws.id, JSON.stringify(ws));
      localStorage.setItem("os-boards", JSON.stringify([ws.id])); localStorage.setItem("os-board", ws.id); localStorage.setItem("os-phone-start", "board");
      localStorage.setItem("os-look", "night"); localStorage.setItem("et-chart-studies", JSON.stringify(["ema"]));
      localStorage.setItem("et-chart-rail:block", "true"); localStorage.setItem("et-chart-rail", "true");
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
    const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    // the chart's engine: plot box, the trend line's width and painted thickness, the EMA's key and plotted width
    const read = () => chart.evaluate(el => {
      const e = window.__widthEngines.filter(x => x.alive && x.host?.isConnected && el.contains(x.host) && x.scene).at(-1), s = e.scene;
      const r = e.layers[2].getBoundingClientRect(), canvas = e.layers[1], g = canvas.getContext("2d"), k = canvas.width / r.width;
      const d = e.book.items.find(x => x.id === "wide-trend");
      let thickness = null, mid = null;
      if (d?.points.length === 2) {
        const [p, q] = d.points.map(pt => ({ x: s.xAt(pt.time), y: s.y(pt.price) }));
        mid = { x: (p.x + q.x) / 2 + (q.x - p.x) * .1, y: (p.y + q.y) / 2 + (q.y - p.y) * .1 };
        const col = g.getImageData(Math.round(mid.x * k), Math.round((mid.y - 12) * k), 1, Math.round(24 * k)).data;
        let rows = 0; for (let i = 3; i < col.length; i += 4) if (col[i] > 127) rows++;
        thickness = rows / k;
      }
      const ema = e.studies.find(x => x.startsWith("ema")), plotted = e.results?.find(x => x.id === "ema")?.lines[0];
      return { ready: s.candles.length > 0, x: r.x, y: r.y, left: s.left, right: s.right, top: s.top, bottom: s.bottom, selected: e.selected,
        width: d?.width, points: d?.points.length, thickness, mid, ema, emaWidth: plotted?.width };
    });
    const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
    async function tap(x, y) { if (mobile) { await touch("touchStart", x, y); await touch("touchEnd"); } else await page.mouse.click(x, y); await frames(); }
    const press = async locator => { if (mobile) await locator.tap(); else await locator.click(); await frames(); };
    async function untilReady() {
      for (let i = 0; i < 50; i++) { const s = await read().catch(() => null); if (s?.ready && s.points === 2) return s; await page.waitForTimeout(100); }
      throw Error(kind + ": the chart never drew candles and the saved trend line");
    }
    // the trend line, saved where it shows: nearly level across 15-75 % of the plot, so its thickness reads straight down
    await chart.locator(".sdk-crosshair").first().waitFor();
    for (let i = 0; i < 50 && !(await read().catch(() => null))?.ready; i++) await page.waitForTimeout(100);
    trend.points = await chart.evaluate(el => { const e = window.__widthEngines.filter(x => x.alive && x.host?.isConnected && el.contains(x.host) && x.scene).at(-1), s = e.scene;
      const at = (fx, fy) => { const x = s.left + (s.right - s.left) * fx, t = s.candles.reduce((a, c) => Math.abs(s.xAt(c.time) - x) < Math.abs(s.xAt(a.time) - x) ? c : a).time; return { time: t, price: Math.round(s.priceAt(s.top + (s.bottom - s.top) * fy) * 100) / 100 }; };
      return [at(.15, .2), at(.75, .17)]; });
    await page.evaluate(trend => localStorage.setItem("et-draw:BTC:ws", JSON.stringify([trend])), trend);
    await page.reload({ waitUntil: "domcontentloaded" });
    async function check(stage) {
      const name = `${kind} ${stage}`;
      await page.waitForTimeout(400);
      let s = await untilReady();
      assert.equal(s.width, undefined, name + ": saved without a width");
      assert.ok(s.thickness >= .9 && s.thickness <= 2, `${name}: Auto paints thin (${s.thickness} px)`);
      if (s.selected !== "wide-trend") await tap(s.x + s.mid.x, s.y + s.mid.y);
      assert.equal((await read()).selected, "wide-trend", name + ": selected");
      const bar = chart.getByRole("toolbar", { name: "Selected drawing" }), select = bar.getByRole("combobox", { name: "Line width" });
      assert.equal(await select.inputValue(), "", name + ": the toolbar reads Auto");
      await select.selectOption("4"); await frames();
      s = await read();
      assert.equal(s.width, 4, name + ": 4 px kept");
      assert.ok(Math.abs(s.thickness - 4) <= 1, `${name}: 4 px painted (${s.thickness} px)`);
      const box = await bar.boundingBox(), host = await chart.boundingBox();
      assert.ok(box.x >= host.x - 1 && box.x + box.width <= host.x + host.width + 1, `${name}: the toolbar fits the chart (${box.width} px)`);
      await chart.screenshot({ path: path.join(out, `${kind}-${stage}-trend-4px.png`), animations: "disabled" });
      const wide = s.thickness;
      await select.selectOption(""); await frames();
      s = await read();
      assert.equal(s.width, undefined, name + ": Auto removes the width");
      // the indicator: 3 px from the width beside it in the list
      await page.keyboard.press("Escape").catch(() => {});
      await tap(s.x + s.left + 5, s.y + s.bottom - 5); // deselect
      await press(chart.getByRole("button", { name: /^Indicators \(1\)/ }));
      await press(page.getByRole("button", { name: /^On chart \(1\)/ }));
      const emaWidth = page.getByRole("combobox", { name: /^Line width for EMA/ });
      assert.equal(await emaWidth.inputValue(), "0", name + ": the EMA reads Auto");
      await emaWidth.selectOption("3"); await frames(); await page.waitForTimeout(300);
      s = await read();
      assert.match(s.ema, /"plots":\{"0":\{"width":3\}\}/, name + ": the EMA's key keeps 3 px");
      assert.equal(s.emaWidth, 3, name + ": the EMA is plotted 3 px");
      await chart.screenshot({ path: path.join(out, `${kind}-${stage}-ema-3px.png`), animations: "disabled" }).catch(() => page.screenshot({ path: path.join(out, `${kind}-${stage}-ema-3px.png`) }));
      await page.getByRole("combobox", { name: /^Line width for EMA/ }).selectOption("0"); await frames(); await page.waitForTimeout(300);
      s = await read();
      assert.equal(s.emaWidth, undefined, name + ": the EMA back to Auto");
      await press(chart.getByRole("button", { name: /^Indicators \(1\)/ })); // close the menu
      results.push({ kind, stage, trendAuto: 1.2, trendWide: wide, ema: "3px then Auto" });
    }
    await check("panel");
    if (!mobile) {
      await chart.getByRole("button", { name: "Expand chart to fullscreen" }).click();
      await chart.locator('.chart-col[data-expanded="true"]').waitFor();
      await check("fullscreen");
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  await writeFile(path.join(out, "line-width.json"), JSON.stringify(results, null, 2));
  for (const r of results) console.log(r.kind.padEnd(8), r.stage.padEnd(10), "| trend 4px painted", r.trendWide.toFixed(1), "px | EMA", r.ema);
} finally { await browser.close(); }
