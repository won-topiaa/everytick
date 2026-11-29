// Checks the script editor in the real chart (owner, 28 Nov 2026: a TradingView-style script editor, step 1), with
// deterministic local feeds (no trading services are contacted). At 1280x900 by mouse and 390x844 by touch it opens the
// editor, adds the starting script to the chart, shows an error on its line, turns the script into an RSI pane with a
// level, shapes and a background, updates the chart, changes an input in the indicator's settings, reopens the script
// from Indicators › On chart, reloads (the script and the chart's copy are kept), types with Tab and Enter, and saves
// a picture of each stage.
//
//   node --experimental-strip-types scripts/check-script-editor.mjs http://127.0.0.1:PORT OUTPUT_DIR
//
// The browser is Playwright's own Chromium, or one already running with --remote-debugging-port when CDP_URL is set.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const [origin, out] = process.argv.slice(2);
if (!/^https?:\/\/[\w.:-]+$/.test(origin) || !out) throw Error("Usage: node --experimental-strip-types scripts/check-script-editor.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });
const sec = 900, now = Math.floor(1795782000 / sec) * sec, mark = 61645;
const market = { symbol: "BTC", name: "Bitcoin", mark, mid: mark, oracle: mark, prev: mark / 1.01, change: .01, openInterest: 10000, volume: 1e8,
  category: "Crypto", tags: ["featured"], dp: 2, tick: .01, maxLeverage: 20, funding: .0001, fundingInterval: 3600 };
const bars = Array.from({ length: 320 }, (_, i) => {
  const price = n => mark * (1 + .004 * Math.sin(n / 14) + .002 * Math.cos(n / 3));
  const open = price(i - 1), close = price(i);
  return { time: now - (319 - i) * sec, open, high: Math.max(open, close) + 25, low: Math.min(open, close) - 25, close, baseVolume: 6, volume: 6 * close, count: 12 };
});
const RSI = `//@version=6
indicator("Momentum check", shorttitle="MC")
len = input.int(14, "Length", minval=2)
r = ta.rsi(close, len)
plot(r, "RSI", color=r > 50 ? color.green : color.red, linewidth=2)
top = hline(70, "Overbought")
bottom = hline(30, "Oversold")
fill(top, bottom, color=color.new(color.purple, 90))
plotshape(ta.crossover(r, 50), "Up", shape.triangleup, location.bottom, color.green)
bgcolor(r > 70 ? color.new(color.red, 85) : na)
`;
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
      const engines = window.__scriptEngines = [];
      Object.defineProperty(Object.prototype, "drawingsVisible", { configurable: true, set(v) {
        Object.defineProperty(this, "drawingsVisible", { value: v, writable: true, configurable: true, enumerable: true });
        engines.push(this);
      } });
      if (sessionStorage.getItem("script-seeded")) return;
      sessionStorage.setItem("script-seeded", "1");
      const ws = { id: "ws-script", name: "Trading", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: now * 1000, updatedAt: now * 1000,
        widgets: [{ id: "chart", kind: "chart", link: "a", x: 0, y: 0, w, h, props: { interval: 900 } }] };
      localStorage.setItem("et-ws:" + ws.id, JSON.stringify(ws));
      localStorage.setItem("os-boards", JSON.stringify([ws.id])); localStorage.setItem("os-board", ws.id); localStorage.setItem("os-phone-start", "board");
      localStorage.setItem("os-look", "night"); localStorage.setItem("et-chart-studies", "[]"); localStorage.removeItem("et-scripts");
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
    await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
    const chart = page.locator('[data-block-id="chart"]');
    await chart.locator(".sdk-crosshair").first().waitFor();
    const press = async locator => { if (mobile) await locator.tap(); else await locator.click(); };
    // the chart's engine: its studies and what each script drew
    const read = () => chart.evaluate(el => {
      const e = window.__scriptEngines.filter(x => x.alive && x.host?.isConnected && el.contains(x.host) && x.scene).at(-1);
      return { studies: e.studies, notice: e.studyNotice.textContent, scripts: (e.results ?? []).filter(r => r.id === "script").map(r => ({
        label: r.label, overlay: r.overlay, params: r.params, lines: r.lines.map(l => ({ name: l.name, style: l.style, drawn: l.values.filter(v => v != null).length, colors: [...new Set((l.colors ?? []).filter(Boolean))].length, dash: l.dash ?? null })),
        fills: (r.fills ?? []).length })) };
    });
    async function until(test, what) {
      for (let i = 0; i < 60; i++) { const s = await read(); if (test(s)) return s; await page.waitForTimeout(100); }
      throw Error(`${kind}: ${what} ` + JSON.stringify(await read()));
    }
    const editor = page.getByRole("region", { name: "Script editor" });
    const status = editor.getByRole("status");
    const code = editor.getByRole("textbox", { name: "Script" });
    // 1. open the editor: the starting script compiles
    await press(chart.getByRole("button", { name: "Script editor" }));
    await editor.waitFor();
    assert.match(await status.innerText(), /My indicator · on the price chart · 2 inputs · 1 plot/);
    if (mobile) {
      const box = await editor.boundingBox();
      assert.ok(box.x <= 1 && box.y <= 1 && box.width >= viewport.width - 1 && box.height >= viewport.height - 1, `${kind}: the editor fills the screen ${JSON.stringify(box)}`);
    }
    await page.screenshot({ path: path.join(out, `${kind}-1-open.png`) });
    // 2. add it to the chart
    await press(editor.getByRole("button", { name: "Add to chart" }));
    let s = await until(s => s.scripts.length === 1 && s.scripts[0].lines[0].drawn > 100, "the script is drawn");
    assert.deepEqual([s.scripts[0].label, s.scripts[0].overlay, s.scripts[0].lines[0].name], ["My indicator", true, "EMA"]);
    assert.ok(s.scripts[0].lines[0].colors === 2, `${kind}: green above, red below`);
    assert.match(await status.innerText(), /Added to the chart/);
    assert.equal(await editor.getByRole("button", { name: "Update on chart" }).count(), 1);
    if (!mobile) await chart.screenshot({ path: path.join(out, `${kind}-2-added.png`) });
    // 3. an error shows on its line, and the chart keeps the working version
    await code.fill(RSI.replace("ta.rsi(close, len)", "ta.rsi(close, lenn)"));
    assert.match(await status.innerText(), /^Line 4: Unknown name 'lenn'\./);
    assert.equal(await editor.locator(".script-gutter .bad").innerText(), "4");
    await press(editor.getByRole("button", { name: "Update on chart" }));
    assert.equal((await read()).scripts[0].label, "My indicator", "a broken script never reaches the chart");
    await page.screenshot({ path: path.join(out, `${kind}-3-error.png`) });
    // 4. the RSI pane: a line coloured by value, two dashed levels, a fill, shapes and a background
    await code.fill(RSI);
    assert.match(await status.innerText(), /Momentum check · in its own pane · 1 input · 5 plots/);
    await press(editor.getByRole("button", { name: "Update on chart" }));
    s = await until(s => s.scripts[0]?.label === "MC", "the chart takes the new version");
    const [rsi, over, under, shapes, bg] = s.scripts[0].lines;
    assert.deepEqual([s.scripts[0].overlay, rsi.colors, over.dash, under.dash, s.scripts[0].fills], [false, 2, [4, 4], [4, 4], 1]);
    assert.ok(shapes.drawn > 0 && shapes.style === "markers" && bg.style === "background", JSON.stringify([shapes, bg]));
    assert.equal(s.studies.length, 1, "updated in place, not added twice");
    await press(editor.getByRole("button", { name: "Close the script editor" }));
    await editor.waitFor({ state: "detached" });
    if (!mobile) await chart.screenshot({ path: path.join(out, `${kind}-4-pane.png`) });
    // 5. the input in the indicator's settings
    await press(chart.getByRole("button", { name: /^Indicators \(1\)/ }));
    await press(page.getByRole("button", { name: /^On chart \(1\)/ }));
    await press(page.getByRole("button", { name: "Settings for MC" }));
    await page.getByRole("spinbutton", { name: "Length" }).fill("21");
    await press(page.getByRole("button", { name: "Save settings" }));
    s = await until(s => s.scripts[0]?.params?.Length === 21, "Length 21 from the settings");
    // 6. Edit from the list reopens this script
    await press(page.getByRole("button", { name: "Edit the script MC" }));
    await editor.waitFor();
    assert.equal(await code.inputValue(), RSI);
    // 7. Tab and Enter: four spaces, and a new line under an if indented one step
    await code.focus();
    await page.keyboard.press(mobile ? "End" : "Meta+ArrowDown").catch(() => {});
    await code.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
    await page.keyboard.type("if r > 80");
    await page.keyboard.press("Enter");
    await page.keyboard.type("x = 1");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    assert.ok((await code.inputValue()).endsWith("if r > 80\n    x = 1\n        "), JSON.stringify((await code.inputValue()).slice(-30)));
    await page.waitForTimeout(700);
    // 8. a reload keeps the saved script and the chart's copy
    await page.reload({ waitUntil: "domcontentloaded" });
    await chart.locator(".sdk-crosshair").first().waitFor();
    s = await until(s => s.scripts[0]?.label === "MC" && s.scripts[0].params?.Length === 21, "the chart's script after a reload");
    await press(chart.getByRole("button", { name: "Script editor" }));
    await editor.waitFor();
    assert.ok((await code.inputValue()).includes("if r > 80"), "the last edit was saved in this browser");
    assert.equal(await editor.getByRole("combobox", { name: "Saved scripts" }).locator("option:checked").innerText(), "Momentum check");
    await page.screenshot({ path: path.join(out, `${kind}-5-reloaded.png`) });
    assert.deepEqual(errors, []);
    results.push({ kind, script: s.scripts[0] });
    await context.close();
  }
  await writeFile(path.join(out, "script-editor.json"), JSON.stringify(results, null, 2));
  for (const r of results) console.log(r.kind.padEnd(8), r.script.label, r.script.overlay ? "overlay" : "pane", r.script.lines.map(l => `${l.name}:${l.style}:${l.drawn}`).join(" "), "fills", r.script.fills);
} finally { await browser.close(); }
