// Deterministic local chart feeds; no trading services are contacted.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const [origin, out, mode] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !out) throw Error("Usage: node --experimental-strip-types scripts/check-trade-markers.mjs http://127.0.0.1:PORT OUTPUT_DIR [--baseline]");
await mkdir(out, { recursive: true });
const now = 1795782000;
const mark = 61645, sec = 900;
const market = { symbol: "BTC", name: "Bitcoin", mark, mid: mark, oracle: mark, prev: mark / 1.01, change: .01, openInterest: 10000, volume: 1e8,
  category: "Crypto", tags: ["featured"], dp: 2, tick: .01, maxLeverage: 20, funding: .0001, fundingInterval: 3600 };
const bars = Array.from({ length: 320 }, (_, i) => {
  const price = n => mark * (1 + .004 * Math.sin(n / 14) + .002 * Math.cos(n / 3));
  const open = price(i - 1), close = price(i);
  return { time: now - (319 - i) * sec, open, high: Math.max(open, close) + 25, low: Math.min(open, close) - 25, close, baseVolume: 6, volume: 6 * close, count: 12 };
});
const trades = [
  ...Array.from({ length: 24 }, (_, i) => ({ id: "usual-" + i, time: now - i, price: mark, quote: 10, side: i % 2 ? "buy" : "sell" })),
  ...Array.from({ length: 16 }, (_, i) => ({ id: "dense-" + i, time: now - (2 + Math.floor(i / 2)) * sec,
    price: bars[317].close + (i % 4 - 1.5) * 12, quote: i < 2 ? 5000 : [1500, 500, 500, 1100][i % 4], side: i % 2 ? "sell" : "buy" })),
];
const browser = await chromium.launch({ channel: "chrome" });
const results = [];
try {
  for (const kind of ["compact", "mobile", "large"]) {
    const mobile = kind === "mobile", viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 };
    const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 2, serviceWorkers: "block" });
    await context.addInitScript(({ kind, now, mobile }) => {
      if (mobile) Object.defineProperty(document, "fullscreenEnabled", { value: false });
      const ws = { id: "ws-markers", name: "Trading", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: now * 1000, updatedAt: now * 1000,
        widgets: [{ id: "chart", kind: "chart", link: "a", x: 0, y: 0, w: kind === "large" ? 24 : 8, h: kind === "large" ? 32 : 14, props: { interval: 900 } }] };
      localStorage.setItem("et-ws:" + ws.id, JSON.stringify(ws));
      localStorage.setItem("os-boards", JSON.stringify([ws.id])); localStorage.setItem("os-board", ws.id);
      localStorage.setItem("os-look", "night"); localStorage.setItem("et-chart-studies", '["ema:50"]');
      localStorage.setItem("et-chart-rail:block", "false");
      localStorage.setItem("et-venue-guide-v1:trade", JSON.stringify({ step: 0, closed: true }));
    }, { kind, now, mobile });
    await context.routeWebSocket("**/*", ws => ws.close());
    await context.route("**/*", async route => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (u.origin === origin && !p.startsWith("/api/")) return route.continue();
      const book = { bids: [[mark - 1, 10]], asks: [[mark + 1, 10]], mid: mark };
      if (p === "/api/live/stream") return route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify({ type: "hello", ready: true, markets: [market], market, book, trades }) + "\n\n" });
      if (p.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
      const json = p === "/api/live/markets" ? { ready: true, markets: [market], rows: [] } : p === "/api/live/book" ? { book, trades }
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
    await chart.locator(".tmark").first().waitFor();
    async function capture(stage) {
      await page.waitForTimeout(600);
      const metrics = await chart.locator(".bubbles").evaluate(el => {
        const rect = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
        const rings = [...el.querySelectorAll(".tmark i")].map(rect);
        const labels = [...el.querySelectorAll(".tmark b")].map(node => ({ ...rect(node), text: node.textContent, font: getComputedStyle(node).fontSize }));
        const hit = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        const overlapArea = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
        return { plot: rect(el), scale: Number(getComputedStyle(el).getPropertyValue("--mark-scale") || 1), rings, labels,
          ringOverlaps: rings.reduce((sum, a, i) => sum + rings.slice(i + 1).filter(b => hit(a, b)).length, 0),
          ringOverlapArea: rings.reduce((sum, a, i) => sum + rings.slice(i + 1).reduce((s, b) => s + overlapArea(a, b), 0), 0),
          labelOverlaps: labels.reduce((sum, a, i) => sum + labels.slice(i + 1).filter(b => hit(a, b)).length + rings.filter(b => hit(a, b)).length, 0) };
      });
      // A fullscreen chart is larger than the panel's element box, so capture the page there.
      const shot = (name, clip) => stage === "fullscreen" || clip
        ? page.screenshot({ path: path.join(out, name), animations: "disabled", clip })
        : chart.screenshot({ path: path.join(out, name), animations: "disabled" });
      await shot(kind + "-" + stage + ".png");
      const parts = [...metrics.rings, ...metrics.labels];
      const x0 = Math.min(...parts.map(r => r.x)) - 36, y0 = Math.min(...parts.map(r => r.y)) - 36;
      const x1 = Math.max(...parts.map(r => r.x + r.width)) + 36, y1 = Math.max(...parts.map(r => r.y + r.height)) + 36;
      const vp = page.viewportSize();
      const clip = { x: Math.max(0, x0), y: Math.max(0, y0) };
      Object.assign(clip, { width: Math.min(vp.width, x1) - clip.x, height: Math.min(vp.height, y1) - clip.y });
      await shot(kind + "-" + stage + "-cluster.png", clip);
      results.push({ kind, stage, ...metrics });
      assert.ok(metrics.rings.length >= 2, "fixture must contain dense opposing marks");
      assert.ok(metrics.labels.length > 0, "amounts remain visible");
      if (mode !== "--baseline") {
        assert.equal(metrics.labelOverlaps, 0, "labels must clear other labels and rings");
        assert.equal(metrics.scale, mobile || kind === "compact" && stage !== "fullscreen" ? .75 : 1);
        assert.equal(Math.max(...metrics.rings.map(r => r.width)), 16 * metrics.scale);
        assert.ok(metrics.labels.every(l => l.font === "10px"), "amount text must remain readable");
      }
      const buttons = chart.locator(".tmark");
      const enabled = await buttons.evaluateAll(nodes => nodes.filter(n => !n.disabled).length);
      assert.ok(enabled > 0, "cursor tool must allow trade inspection");
      const first = buttons.first();
      // Keyboard navigation reaches even rings underneath an opposing ring.
      await first.focus();
      await chart.getByRole("tooltip").waitFor();
      const label = await first.getAttribute("aria-label");
      assert.match(label, /^(Buy|Sell) \$/);
      assert.equal(await chart.locator(".trade-inspect-head span").textContent(), label.split(" ")[0]);
      assert.equal(await chart.locator(".trade-inspect-head strong").textContent(), label.slice(label.indexOf("$"), label.indexOf(" ·")));
      assert.match(await chart.locator(".trade-inspect time").textContent(), /^Candle ·/);
      await first.press("ArrowRight");
      assert.ok(await buttons.evaluateAll(nodes => nodes.some(n => n === document.activeElement)));
      await page.keyboard.press("Escape");
      await chart.getByRole("tooltip").waitFor({ state: "detached" });
      // Use the exposed topmost marker to check real pointer/touch pinning.
      const top = await buttons.evaluateAll(nodes => nodes.findIndex(n => {
        const r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return n.contains(hit);
      }));
      assert.ok(top >= 0);
      if (mobile) await buttons.nth(top).tap(); else {
        await buttons.nth(top).hover(); await chart.getByRole("tooltip").waitFor();
        await buttons.nth(top).click();
      }
      assert.equal(await buttons.nth(top).getAttribute("aria-pressed"), "true");
      await chart.getByRole("tooltip").waitFor();
      await shot(kind + "-" + stage + "-inspect.png");
      await page.mouse.click(2, 2);
      await chart.getByRole("tooltip").waitFor({ state: "detached" });
    }
    await capture("panel");
    const expand = chart.getByRole("button", { name: "Expand chart to fullscreen" });
    if (mobile) await expand.tap(); else await expand.click();
    await chart.locator('.chart-col[data-expanded="true"]').waitFor();
    assert.ok(await chart.locator("[data-chart-fullscreen]").evaluate((el, mobile) => mobile ? el.matches(":popover-open") : document.fullscreenElement === el, mobile));
    await capture("fullscreen");
    await chart.getByRole("button", { name: "Exit chart fullscreen" }).click();
    await chart.locator('.chart-col[data-expanded="true"]').waitFor({ state: "detached" });
    await capture("restored");
    assert.deepEqual(errors, []);
    await context.close();
  }
  for (const kind of ["compact", "mobile", "large"]) {
    const panel = results.find(r => r.kind === kind && r.stage === "panel");
    const restored = results.find(r => r.kind === kind && r.stage === "restored");
    assert.deepEqual(restored.rings.map(r => [r.width, r.height]), panel.rings.map(r => [r.width, r.height]), "exiting fullscreen must restore marker sizing/grouping");
    assert.deepEqual(restored.labels.map(l => l.text), panel.labels.map(l => l.text));
  }
  await writeFile(path.join(out, "metrics.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results.map(({ kind, stage, plot, scale, rings, labels, ringOverlaps, ringOverlapArea, labelOverlaps }) => ({ kind, stage, plot: [Math.round(plot.width), Math.round(plot.height)], scale,
    diameters: [...new Set(rings.map(r => r.width))], rings: rings.length, amounts: labels.map(l => l.text), ringOverlaps, ringOverlapArea: Math.round(ringOverlapArea), labelOverlaps })), null, 2));
} finally { await browser.close(); }
