// Checks the phone's first screen in the real app (owner, 29 Nov 2026, with TradingView's app beside it: "on a phone,
// open on a watchlist of the markets I chose, not on a chart"), with deterministic local feeds (no trading services
// are contacted; no wallet). At 390x844 by touch:
//   - /os opens on the watchlist: the four starred markets with price and the day's move; Most traded, Gainers, Losers
//   - Explore: category chips, cards with the day's line, today's movers, the news
//   - a row opens its market on the trading board with the chart shown; ‹ and Back return to the watchlist
//   - Edit removes a market from the watchlist; Menu opens a place (Portfolio) on its board
//   - an address naming a market opens on the board; "Opens on: Trade" opens on the board after a reload
// and at 1280x900 the terminal is unchanged (no watchlist screen). Saves pictures.
//
//   node --experimental-strip-types scripts/check-phone-home.mjs http://127.0.0.1:PORT OUTPUT_DIR
//
// The browser is Playwright's own Chromium, or one already running with --remote-debugging-port when CDP_URL is set.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const [origin, out] = process.argv.slice(2);
if (!/^https?:\/\/[\w.:-]+$/.test(origin) || !out) throw Error("Usage: node --experimental-strip-types scripts/check-phone-home.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });
const now = Math.floor(1795782000 / 3600) * 3600;
const mk = (symbol, name, category, mark, change, volume, dp = 2) => ({ symbol, name, logo: null, tags: [], category, mark, mid: mark, oracle: mark, prev: mark / (1 + change), change,
  openInterest: 1e6, volume, dp, tick: 1 / 10 ** dp, maxLeverage: 20, funding: .0001, fundingInterval: 3600, postOnly: false, hours: null, session: null, earnings: null,
  baseLotsDecimals: 3, takerFee: 0, makerFee: 0, maintenanceBps: 0, fundingStart: 0 });
const markets = [
  mk("BTC", "Bitcoin", "Crypto", 59_485, -.0049, 9e8, 0), mk("ETH", "Ethereum", "Crypto", 1_649.9, -.004, 5e8, 1), mk("SOL", "Solana", "Crypto", 70.79, -.0072, 3e8),
  mk("HYPE", "Hyperliquid", "Crypto", 63.266, .0044, 2e8, 3), mk("PONS", "Pons", "Crypto", .10255, .0219, 4e6, 5),
  mk("NVDA", "Nvidia", "Stocks", 150.12, .012, 6e7), mk("XAU", "Gold", "Commodities", 3_652.3, .0241, 5e7, 1), mk("EUR", "Euro", "FX", 1.1612, -.0011, 2e7, 4),
];
const spark = (m) => Array.from({ length: 25 }, (_, i) => m.mark * (1 + m.change * i / 24 + .002 * Math.sin(i / 2)));
const news = { top: [
  { title: "Bitcoin holds near 59,000 as funding cools", source: "Fixture Wire", time: now * 1000 - 40 * 60_000, url: "https://example.com/a", image: null },
  { title: "Gold climbs for a third day", source: "Fixture Daily", time: now * 1000 - 3 * 3600_000, url: "https://example.com/b", image: null },
] };
const bars = (sec, mark) => Array.from({ length: 120 }, (_, i) => { const c = mark * (1 + .004 * Math.sin(i / 7)), o = mark * (1 + .004 * Math.sin((i - 1) / 7)); return { time: now - (119 - i) * sec, open: o, high: Math.max(o, c) * 1.001, low: Math.min(o, c) * .999, close: c, baseVolume: 5, volume: 5 * c, count: 9 }; });

const browser = process.env.CDP_URL ? await chromium.connectOverCDP(process.env.CDP_URL) : await chromium.launch();
async function phone({ width = 390, height = 844, touch = true, seed, marketsDelay = 0, js = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 2, serviceWorkers: "block", javaScriptEnabled: js });
  await context.addInitScript((seed) => {
    if (sessionStorage.getItem("seeded")) return; sessionStorage.setItem("seeded", "1");
    localStorage.setItem("os-look", "night"); localStorage.setItem("et-chart-studies", "[]");
    localStorage.setItem("et-venue-guide-v1:trade", JSON.stringify({ step: 0, closed: true }));
    for (const [k, v] of Object.entries(seed || {})) localStorage.setItem(k, v);
  }, seed);
  await context.routeWebSocket("**/*", ws => ws.close());
  await context.route("**/*", async route => {
    const u = new URL(route.request().url()), p = u.pathname;
    if (u.origin === origin && !p.startsWith("/api/")) return route.continue();
    if (u.origin !== origin) return route.fulfill({ status: 204, body: "" });
    const btc = markets[0], book = { bids: [[btc.mark - 1, 10]], asks: [[btc.mark + 1, 10]], mid: btc.mark };
    if (p === "/api/live/stream") return route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify({ type: "hello", ready: true, markets, market: btc, book, trades: [] }) + "\n\n" });
    if (p.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
    const sym = u.searchParams.get("symbol") || "BTC", m = markets.find(x => x.symbol === sym) || btc, sec = Number(u.searchParams.get("interval") || 3600);
    if (p === "/api/live/markets" && marketsDelay) await new Promise((ok) => setTimeout(ok, marketsDelay));
    const json = p === "/api/points/alpha/me" ? { seats: 200, confirmed: 0, left: 200, gate: false, me: null, pass: false }
      : p === "/api/live/markets" ? { ready: true, markets, rows: [] } : p === "/api/live/sparks" ? { rows: Object.fromEntries(markets.map(m => [m.symbol, spark(m)])), complete: true }
      : p === "/api/worker/news/front" ? news : p === "/api/live/book" ? { book, trades: [] }
      : p.endsWith("/candles") ? { symbol: sym, interval: sec, cols: u.searchParams.has("before") ? encodeCandles([]) : encodeCandles(bars(sec, m.mark)), more: false, feed: "trades" }
      : p.includes("releases") ? { indicators: [], schedule: [] } : p.includes("whales") ? { rows: [], whales: [] } : p.includes("liqmap") ? { map: [], positions: [] }
      : { items: [], rows: [], markets: [], venues: [] };
    return route.fulfill({ json });
  });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error" && process.env.DEBUG_CONSOLE) console.log("console:", m.text().slice(0, 400)); });
  page.setDefaultTimeout(15000);
  return { context, page, errors };
}
const rowsOf = page => page.locator(".ph-rows:not(.ph-skel) .ph-row").evaluateAll(els => els.map(e => ({ id: e.querySelector(".ph-id b")?.textContent, name: e.querySelector(".ph-id small")?.textContent, price: e.querySelector(".ph-px b")?.textContent, move: e.querySelector(".ph-px small")?.textContent })));
const result = {};
try {
  // 0. loading (owner, 29 Nov 2026: "load like this when the app opens on a phone"): before the code runs the server's
  // splash covers the phone (and nothing on a desk); then the watchlist's grey shape with the mark until prices arrive
  {
    for (const [w, shown] of [[390, true], [1280, false]]) {
      // the page's own inline head script runs (it sets the look); the app's code is held back
      const { context, page } = await phone({ width: w, height: 844, touch: w < 720 });
      await page.route("**/_next/static/chunks/**", r => r.abort());
      await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(400);
      const display = await page.locator(".ph-splash").evaluate(el => getComputedStyle(el).display).catch(() => "absent");
      assert.equal(display !== "none" && display !== "absent", shown, `${w}px before the code: splash ${display}`);
      if (shown) {
        assert.equal(await page.locator(".ph-splash .ph-brand p").textContent(), "Trade all of Solana.");
        assert.ok(await page.locator(".ph-splash .ph-sk-dot").count() >= 8, "the watchlist's shape");
        await page.screenshot({ path: path.join(out, "0-before-code.png"), animations: "disabled", timeout: 10000 }).catch(e => console.log("before-code picture skipped:", e.message.split("\n")[0]));
      }
      await context.close();
    }
    const { context, page, errors } = await phone({ marketsDelay: 1800 });
    await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
    await page.locator(".ph").waitFor();
    assert.equal(await page.locator(".ph-splash").count(), 0, "the server's splash is gone once the code runs");
    // prices may already be in when the screen opens (a live site's stream can beat the code): then no mark is needed
    const pricedAtOpen = await page.locator(".ph-rows:not(.ph-skel) .ph-row").count() > 0 && !(await page.locator(".ph.branding").count());
    if (!pricedAtOpen) {
      assert.ok(await page.locator(".ph.branding .ph-brand").isVisible(), "the mark over the list as the screen opens");
      // under the mark: grey rows while prices load, or the rows when they came in under it
      assert.ok(await page.locator(".ph-body .ph-skel .ph-sk-dot").count() + await page.locator(".ph-rows:not(.ph-skel) .ph-row").count() >= 1, "grey rows (or the rows) under the mark");
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(out, "0-opening.png"), animations: "disabled" });
      // then the mark goes and the grey rows stay until the prices arrive
      await page.locator(".ph-brand").waitFor({ state: "detached", timeout: 3000 });
      assert.equal(await page.locator(".ph.branding").count(), 0);
      assert.ok(await page.locator(".ph-body .ph-skel .ph-sk-dot").count() + await page.locator(".ph-rows:not(.ph-skel) .ph-row").count() >= 1, "grey rows or the rows after the mark");
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(out, "0-loading.png"), animations: "disabled" });
    } else console.log("prices were in when the screen opened: no mark, as meant");
    await page.locator(".ph .ph-row:not(:has(.skel))").first().waitFor();
    assert.equal(await page.locator(".ph-body .ph-skel").count(), 0, "the rows replace the grey shape");
    assert.deepEqual(errors, []);
    await context.close();
  }
  // 1. a phone opens on the watchlist
  {
    const { context, page, errors } = await phone();
    await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
    await page.locator(".ph .ph-row:not(:has(.skel))").first().waitFor();
    assert.equal(await page.locator(".ph-head h1").textContent(), "Watchlist");
    assert.equal(await page.locator(".os-bar").count(), 0, "the board is not drawn under the watchlist");
    let rows = await rowsOf(page);
    assert.deepEqual(rows.map(r => r.id), ["SOL", "BTC", "ETH", "HYPE"], "the starred markets, in order");
    assert.deepEqual(rows[1], { id: "BTC", name: "Bitcoin", price: "59,485", move: "−293 −0.49%" });
    assert.ok(await page.locator(".ph-now").textContent().then(t => /SOL/.test(t)), "the trading board's market above the tabs");
    await page.screenshot({ path: path.join(out, "1-watchlist.png") });
    await page.getByRole("button", { name: "Most traded" }).tap();
    assert.deepEqual((await rowsOf(page)).map(r => r.id).slice(0, 4), ["BTC", "ETH", "SOL", "HYPE"]);
    await page.getByRole("button", { name: "Gainers" }).tap();
    assert.deepEqual((await rowsOf(page)).map(r => r.id), ["XAU", "PONS", "NVDA", "HYPE"]);
    await page.getByRole("button", { name: "Watchlist" }).first().tap();
    // Edit removes a market
    await page.getByRole("button", { name: "Edit" }).tap();
    await page.getByRole("button", { name: "Remove HYPE from the watchlist" }).tap();
    rows = await rowsOf(page);
    assert.deepEqual(rows.map(r => r.id), ["SOL", "BTC", "ETH"]);
    assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem("os-favorites"))), ["SOL", "BTC", "ETH"], "kept on the device");
    await page.getByRole("button", { name: "Done" }).tap();
    // Explore
    await page.locator(".ph-tabs").getByRole("button", { name: "Explore" }).tap();
    await page.locator(".ph-card").first().waitFor();
    assert.equal(await page.locator(".ph-head h1").textContent(), "Explore");
    const chips = await page.locator(".ph-chips button").allTextContents();
    assert.deepEqual(chips, ["Crypto", "Stocks", "Commodities", "FX"]);
    assert.deepEqual(await page.locator(".ph-card-id b").allTextContents(), ["BTC", "ETH", "SOL", "HYPE", "PONS"]);
    assert.equal(await page.locator(".ph-card .spark path").count() > 0, true, "cards carry the day's line");
    await page.locator(".ph-news a").first().waitFor();
    assert.deepEqual(await page.locator(".ph-news b").allTextContents(), news.top.map(s => s.title));
    await page.screenshot({ path: path.join(out, "2-explore.png") });
    await page.getByRole("button", { name: "Stocks" }).tap();
    assert.deepEqual(await page.locator(".ph-card-id b").allTextContents(), ["NVDA"]);
    // a row opens its market on the trading board, chart shown; ‹ comes back
    await page.locator(".ph-tabs").getByRole("button", { name: "Watchlist" }).tap();
    await page.locator(".ph-row", { hasText: "BTC" }).tap();
    await page.locator(".os-bar").waitFor();
    await page.locator('.os-dock button[aria-pressed="true"]').waitFor();
    assert.equal(await page.locator('.os-dock button[aria-pressed="true"]').textContent(), "Chart");
    const trade = await page.evaluate(() => { const id = localStorage.getItem("os-board"); return JSON.parse(localStorage.getItem("et-ws:" + id) || "{}"); });
    assert.equal(trade.template, "os-trade"); assert.equal(trade.links.a, "BTC", "the board is on BTC");
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(out, "3-board.png") });
    await page.goBack();
    await page.locator(".ph").waitFor();
    assert.equal(await page.locator(".ph-head h1").textContent(), "Watchlist", "Back returns to the watchlist");
    assert.ok(/BTC/.test(await page.locator(".ph-now").textContent()), "BTC is now the market above the tabs");
    await page.locator(".ph-now").tap();
    await page.locator(".os-back").tap();
    await page.locator(".ph").waitFor();
    // Menu: a place on its board
    await page.locator(".ph-tabs").getByRole("button", { name: "Menu" }).tap();
    const menu = page.getByRole("dialog", { name: "Menu" });
    await menu.waitFor();
    await page.screenshot({ path: path.join(out, "4-menu.png") });
    await menu.getByRole("button", { name: /^Portfolio/ }).tap();
    await page.locator(".os-bar").waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("et-ws:" + localStorage.getItem("os-board")) || "{}").template), "os-portfolio");
    assert.deepEqual(errors, []);
    result.watch = rows; await context.close();
  }
  // 2. an address that names a market opens on the board; "Opens on: Trade" opens on the board after a reload
  {
    const { context, page, errors } = await phone();
    await page.goto(origin + "/os?market=ETH", { waitUntil: "domcontentloaded" });
    await page.locator(".os-bar").waitFor();
    assert.equal(await page.locator(".ph").count(), 0, "a market's address opens its board");
    await page.locator(".os-back").tap();
    await page.locator(".ph").waitFor();
    await page.locator(".ph-tabs").getByRole("button", { name: "Menu" }).tap();
    await page.getByRole("button", { name: "Opens on: Watchlist" }).tap();
    assert.equal(await page.evaluate(() => localStorage.getItem("os-phone-start")), "board");
    await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
    await page.locator(".os-bar").waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.locator(".ph").count(), 0, "opens on the board when chosen");
    assert.deepEqual(errors, []);
    await context.close();
  }
  // 3. a desk is unchanged
  {
    // a board of a chart and a ticket, as the other checks seed (the default board's other blocks want feeds these
    // fixtures do not have)
    const ws = { id: "ws-desk", name: "Trade", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: now * 1000, updatedAt: now * 1000,
      widgets: [{ id: "chart", kind: "chart", link: "a", x: 0, y: 0, w: 16, h: 20, props: { interval: 3600 } }, { id: "ticket", kind: "order", link: "a", x: 16, y: 0, w: 8, h: 20 }] };
    const { context, page, errors } = await phone({ width: 1280, height: 900, touch: false, seed: { ["et-ws:" + ws.id]: JSON.stringify(ws), "os-boards": JSON.stringify([ws.id]), "os-board": ws.id } });
    await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
    await page.locator(".os-bar").waitFor();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(out, "5-desk.png") });
    assert.equal(await page.locator(".ph").count(), 0);
    assert.equal(await page.locator(".os-back").count(), 0, "no way back to a watchlist on a desk");
    assert.equal(await page.locator(".os-mark .os-brand-name").count(), 1, "the desk keeps its mark and menu: " + await page.locator(".os-bar").innerHTML().then(h => h.slice(0, 300)));
    assert.deepEqual(errors, []);
    await context.close();
  }
  await writeFile(path.join(out, "phone-home.json"), JSON.stringify(result, null, 2));
  console.log("phone home OK:", result.watch.map(r => `${r.id} ${r.price} ${r.move}`).join(" | "));
} finally { await browser.close(); }
