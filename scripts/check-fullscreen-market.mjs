// Run against a local production build. Market fixtures keep the chart and checks independent of live feeds.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const [origin, out] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !out) throw Error("Usage: node scripts/check-fullscreen-market.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });
const markets = [["BTC", "Bitcoin", 88000], ["ETH", "Ethereum", 3200]].map(([symbol, name, mark]) => ({
  symbol, name, mark, mid: mark, oracle: mark, prev: mark / 1.01, change: .01, openInterest: 10000, volume: 1e8,
  category: "Crypto", tags: ["featured"], dp: 2, tick: .01, maxLeverage: 20, funding: .0001, fundingInterval: 3600,
}));
const mint = "So11111111111111111111111111111111111111112";
const token = { mint, symbol: "WSOL", name: "Wrapped SOL", icon: null, price: 123 };
const now = Math.floor(Date.now() / 1000);
function bars(mark, sec) {
  return encodeCandles(Array.from({ length: 320 }, (_, i) => {
    const price = n => mark * (1 + .018 * Math.sin(n / 14) + .008 * Math.cos(n / 3));
    const open = price(i - 1), close = price(i);
    return { time: (Math.floor(now / sec) - 319 + i) * sec, open, high: Math.max(open, close) * 1.001, low: Math.min(open, close) * .999, close, baseVolume: 6, volume: 6 * close, count: 12 };
  }));
}
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const mobile of [false, true]) {
    const device = mobile ? "mobile" : "desktop";
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 };
    const ctx = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 1, serviceWorkers: "block" });
    await ctx.addInitScript(({ mobile, mint, now }) => {
      if (mobile) Object.defineProperty(document, "fullscreenEnabled", { value: false });
      const ws = { id: "ws-check-switch", name: "Trading", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: now * 1000, updatedAt: now * 1000,
        widgets: [{ id: "chart", kind: "chart", link: "a", x: 0, y: 0, w: 18, h: 24, props: { interval: 900 } }, { id: "book", kind: "book", link: "a", x: 18, y: 0, w: 6, h: 24 }] };
      localStorage.setItem("et-ws:" + ws.id, JSON.stringify(ws));
      localStorage.setItem("os-boards", JSON.stringify([ws.id])); localStorage.setItem("os-board", ws.id); localStorage.setItem("os-phone-start", "board");
      localStorage.setItem("os-favorites", JSON.stringify(["ETH", "BTC", "tk:" + mint]));
      localStorage.setItem("os-look", "night"); localStorage.setItem("et-chart-studies", '["ema:50"]');
      localStorage.setItem("et-draw:BTC:ws", JSON.stringify([{ id: "btc-line", type: "horizontal", points: [{ time: now - 900, price: 88000 }], locked: false }]));
    }, { mobile, mint, now });
    await ctx.routeWebSocket("**/*", ws => ws.close());
    await ctx.route("**/*", async route => {
      const u = new URL(route.request().url()), p = u.pathname, symbol = u.searchParams.get("symbol"), sec = Number(u.searchParams.get("interval") || 900);
      if (u.origin === origin && !p.startsWith("/api/")) return route.continue();
      const market = markets.find(m => m.symbol === symbol) ?? markets[0];
      const book = { bids: [[market.mark - 1, 10]], asks: [[market.mark + 1, 10]], mid: market.mark };
      if (p === "/api/live/stream") return route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify({ type: "hello", ready: true, markets, market, book, trades: [] }) + "\n\n" });
      if (p.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
      const json = p === "/api/live/markets" ? { ready: true, markets, rows: [] } : p === "/api/live/book" ? { book, trades: [] }
        : p.endsWith("/candles") ? { symbol, interval: sec, cols: u.searchParams.has("before") ? encodeCandles([]) : bars(p.includes("/tokens/") ? token.price : market.mark, sec), more: false, feed: "trades" }
        : p === "/api/tokens/" + mint ? token : p.includes("releases") ? { indicators: [], schedule: [] }
        : p.includes("whales") ? { rows: [], whales: [] } : p.includes("liqmap") ? { map: [], positions: [] } : { items: [], rows: [], markets: [], venues: [] };
      return route.fulfill({ json });
    });
    const page = await ctx.newPage(), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
    page.setDefaultTimeout(12000);
    await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
    const chart = page.locator('[data-block-id="chart"]');
    const press = button => mobile ? button.tap() : button.click();
    const picker = symbol => page.getByRole("button", { name: "Change chart market, current " + symbol, exact: true });
    const dialog = page.getByRole("dialog", { name: "Choose a market" });
    const favourite = symbol => dialog.getByRole("group", { name: "Favourite markets" }).getByRole("button", { name: symbol, exact: true });
    const board = () => JSON.parse(localStorage.getItem("et-ws:ws-check-switch"));
    await press(chart.getByRole("button", { name: "Expand chart to fullscreen" }));
    await picker("BTC").waitFor();
    const host = await page.locator("[data-chart-fullscreen]").elementHandle();
    async function stillFull() {
      assert.ok(await host.evaluate((el, mobile) => mobile ? el.matches(":popover-open") : document.fullscreenElement === el, mobile));
      const rect = await chart.locator(".chart-col").boundingBox();
      assert.deepEqual(rect, { x: 0, y: 0, ...viewport });
    }
    await stillFull();
    if (await chart.getByTitle("Show drawing tools").count()) await press(chart.getByTitle("Show drawing tools"));
    await chart.getByTitle("Remove 1 drawing (locked ones stay)").waitFor();
    const overlay = chart.locator(".chip").filter({ hasText: /^Liq map$/ });
    if (await overlay.isVisible()) await press(overlay);
    else {
      await press(chart.getByTitle("Chart overlays")); await press(page.getByRole("menuitemcheckbox", { name: /Liq map/ }));
      await press(chart.getByTitle("Chart overlays"));
    }
    await press(picker("BTC")); await dialog.waitFor();
    await dialog.getByRole("button", { name: "Ethereum", exact: false }).waitFor();
    await favourite("ETH").click({ trial: true });
    await dialog.evaluate(async el => {
      await Promise.all(el.parentElement.getAnimations().map(animation => animation.finished));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await page.screenshot({ path: path.join(out, device + "-picker.png"), animations: "disabled" });
    if (!mobile) {
      await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" }); await stillFull();
      assert.equal(await picker("BTC").evaluate(el => el === document.activeElement), true);
      await press(picker("BTC"));
      await dialog.getByRole("button", { name: "Crypto", exact: true }).click();
      const search = dialog.getByRole("textbox", { name: "Search markets" });
      await search.fill("eth"); await search.press("ArrowDown"); await search.press("Enter");
    } else await press(favourite("ETH"));
    await picker("ETH").waitFor(); await dialog.waitFor({ state: "hidden" }); await stillFull();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("et-ws:ws-check-switch")).links.a === "ETH");
    await chart.getByTitle("No drawings").waitFor();
    assert.equal(await chart.getByRole("button", { name: "15m", exact: true }).getAttribute("aria-pressed"), "true");
    assert.ok(!(await overlay.getAttribute("class")).split(" ").includes("on"));
    await chart.getByRole("button", { name: "Indicators (1)", exact: true }).waitFor();
    await chart.locator(".w-chart-bar").getByText("3,200.00", { exact: true }).waitFor({ state: "attached" });
    await page.screenshot({ path: path.join(out, device + "-switched.png") });
    // Pin the chart, then switch back. The board/book must stay on ETH; BTC's drawing belongs to BTC.
    await press(picker("ETH")); await press(dialog.getByRole("radio", { name: /Its own/ }));
    await press(picker("ETH")); await press(favourite("BTC")); await picker("BTC").waitFor(); await stillFull();
    await chart.getByTitle("Remove 1 drawing (locked ones stay)").waitFor();
    assert.equal((await page.evaluate(board)).links.a, "ETH");
    // Crossing into a different chart implementation must not remove the browser's fullscreen element.
    await press(picker("BTC")); await press(favourite("WSOL")); await chart.locator(".chart-focus-market").getByRole("button", { name: /current WSOL/ }).waitFor(); await stillFull();
    await press(picker("WSOL")); await press(favourite("BTC")); await chart.locator(".chart-focus-market").getByRole("button", { name: /current BTC/ }).waitFor(); await stillFull();
    await press(chart.getByRole("button", { name: "Exit chart fullscreen" }));
    await picker("BTC").waitFor({ state: "detached" });
    const ws = await page.evaluate(board);
    assert.equal(ws.links.a, "ETH"); assert.equal(ws.widgets.find(w => w.id === "chart").link, null);
    if (!mobile) await page.locator('[data-block-id="book"] .sympick-btn').getByText("ETH", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log(`${device} ${viewport.width}x${viewport.height}: fullscreen market switch, board/pin, preferences, drawings and token renderer passed`);
    await ctx.close();
  }
} finally { await browser.close(); }
