// Run against a local production build; market and alpha-pass fixtures are browser-only.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";
import { normalizePulseToken, normalizeStockToken, normalizePreIpoToken } from "../features/trench/model/trench.ts";

const [origin, out] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !out) throw Error("Usage: node scripts/check-asset-switch.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });
const now = Math.floor(Date.now() / 1000);
const tokens = [
  ["cbbtcf1111111111111111111111111111111111111", "cbBTC", "Coinbase Wrapped BTC", 88200],
  ["So11111111111111111111111111111111111111112", "WSOL", "Wrapped SOL", 140],
  ["Bonk111111111111111111111111111111111111111", "BONK", "Bonk", .00002],
].map(([mint, symbol, name, price]) => ({
  mint, symbol, name, price, decimals: 9, liquidity: 1e7, mcap: 1e9, vol1h: 1e6,
  vol24h: 1e7, holders: 50000, change24h: 2, risk: 0, verified: true, stage: "migrated", createdAt: now - 86400 * 100,
}));
const companies = [
  { mint: "XsNVDA111111111111111111111111111111111111", symbol: "NVDAx", name: "NVIDIA", price: 185, volume24h: 1e7, change24h: .02 },
  { mint: "XsTSLA111111111111111111111111111111111111", symbol: "TSLAx", name: "Tesla", price: 440, volume24h: 1e7, change24h: -.01 },
];
const preipo = [
  { mint: "PreOPEN11111111111111111111111111111111111", symbol: "OPENAI", name: "OpenAI", price: 882.45, change24h: 2 },
  { mint: "PreSPAC11111111111111111111111111111111111", symbol: "SPACEX", name: "SpaceX", price: 425, change24h: 1 },
];
const assets = [...tokens.map(t => normalizePulseToken(t)), ...companies.map(t => normalizeStockToken(t)), ...preipo.map(t => normalizePreIpoToken(t))];
function candles(price, sec) {
  return encodeCandles(Array.from({ length: 120 }, (_, i) => {
    const close = price * (1 + .01 * Math.sin(i / 12));
    return { time: (Math.floor(now / sec) - 119 + i) * sec, open: close * .999, high: close * 1.002, low: close * .998, close, volume: 1000, baseVolume: 10, count: 10 };
  }));
}
const browser = await chromium.launch({ channel: "chrome" });
let activePage;
try {
  for (const width of [1440, 390, 320]) {
    const mobile = width < 500, device = mobile ? "mobile-" + width : "desktop";
    const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block" });
    await context.addInitScript(({ assets, mobile }) => {
      if (mobile) Object.defineProperty(document, "fullscreenEnabled", { value: false });
      localStorage.setItem("et-product-tour-v1", "done");
      localStorage.setItem("et-theme", "dark");
      localStorage.setItem("et-trench-stars", JSON.stringify([assets[1].mint]));
      sessionStorage.setItem("et-trench-swr-v1", JSON.stringify({
        fresh: [], stretch: [], migrated: assets.filter(a => a.assetClass === "meme"),
        stocks: assets.filter(a => a.assetClass === "stock"), preipo: assets.filter(a => a.assetClass === "preipo"),
      }));
    }, { assets, mobile });
    await context.routeWebSocket("**/*", ws => ws.close());
    await context.route("**/*", route => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (u.origin === origin && !p.startsWith("/api/")) return route.continue();
      if (p.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
      const asset = assets.find(a => p.includes(a.mint)) ?? assets[0];
      const json = p === "/api/points/alpha/me" ? { gate: true, pass: true }
        : p === "/api/tokens/pulse" ? { fresh: [], stretch: [], migrated: tokens }
        : p === "/api/tokens/trending" ? { trending: tokens, traded: [] }
        : p === "/api/tokens/stocks" ? { companies, sectors: [] }
        : p === "/api/tokens/preipo" ? { preipo }
        : p.endsWith("/candles") ? { cols: candles(asset.price, Number(u.searchParams.get("interval") || 900)), more: false, feed: "trades" }
        : p === "/api/tokens/" + asset.mint ? { ...asset, token: asset }
        : { rows: [], events: [], trades: [], holders: [], markets: [], items: [], ready: true };
      return route.fulfill({ json });
    });
    const page = await context.newPage(), errors = [];
    activePage = page;
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(20000);
    const press = locator => mobile ? locator.tap() : locator.click();
    const header = symbol => page.locator(".tr-info-bar").getByRole("button", { name: "Change symbol (" + symbol + ")", exact: true });
    const dialog = page.getByRole("dialog", { name: "Change symbol" });
    const current = async symbol => {
      await header(symbol).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("token"), assets.find(a => a.symbol === symbol).mint);
    };
    await page.goto(origin + "/os?tab=explore&token=" + tokens[0].mint, { waitUntil: "domcontentloaded" });
    await current("cbBTC");
    await press(header("cbBTC"));
    await dialog.getByRole("tab", { name: "Tokens", exact: true }).waitFor();
    assert.equal(await dialog.getByRole("tab", { name: "Stocks", exact: true }).count(), 0);
    assert.equal(await dialog.getByRole("option").count(), 3);
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, JSON.stringify(bounds));
    await page.screenshot({ path: path.join(out, device + "-tokens-picker.png") });
    await press(dialog.getByRole("tab", { name: "★", exact: true }));
    assert.equal(await dialog.getByRole("option").count(), 1);
    await press(dialog.getByRole("option", { name: /WSOL/ }));
    await current("WSOL");
    await press(page.locator(".tr-ticker-strip").getByRole("button", { name: /BONK/ }));
    await current("BONK");
    await page.goBack(); await current("WSOL");
    await page.goForward(); await current("BONK");
    await press(header("BONK"));
    const search = dialog.getByRole("textbox", { name: "Search symbols" });
    await search.fill(tokens[0].mint);
    await search.press("Enter"); await current("cbBTC");
    await page.screenshot({ path: path.join(out, device + "-tokens-switched.png") });
    await press(page.getByRole("button", { name: "Expand chart to fullscreen", exact: true }));
    const full = page.locator("[data-chart-fullscreen]");
    const picker = symbol => full.locator(".chart-focus-market").getByRole("button", { name: "Change symbol (" + symbol + ")", exact: true });
    await press(picker("cbBTC"));
    await dialog.getByRole("tab", { name: "Tokens", exact: true }).waitFor();
    assert.ok(await dialog.evaluate(el => !!el.closest("[data-chart-fullscreen]")));
    await press(dialog.getByRole("option", { name: /WSOL/ }));
    await picker("WSOL").waitFor();
    assert.ok(await full.evaluate((el, mobile) => mobile ? el.matches(":popover-open") : document.fullscreenElement === el, mobile));
    await page.screenshot({ path: path.join(out, device + "-fullscreen-switched.png") });
    await press(page.getByRole("button", { name: "Exit chart fullscreen", exact: true }));
    await current("WSOL");
    // Stocks retain their pinned dock and the All / Stocks / Pre-IPO / starred picker.
    await page.goto(origin + "/os?tab=stocks&token=" + companies[0].mint, { waitUntil: "domcontentloaded" });
    await current("NVDAx");
    await press(header("NVDAx"));
    await press(dialog.getByRole("tab", { name: "Stocks", exact: true }));
    assert.equal(await dialog.getByRole("option").count(), 2);
    await press(dialog.getByRole("option", { name: /TSLAx/ })); await current("TSLAx");
    await press(page.locator(".tr-ticker-strip").getByRole("button", { name: /OPENAI/ })); await current("OPENAI");
    await press(header("OPENAI"));
    await press(dialog.getByRole("tab", { name: "Pre-IPO", exact: true }));
    await press(dialog.getByRole("option", { name: /SPACEX/ })); await current("SPACEX");
    await page.screenshot({ path: path.join(out, device + "-stocks-switched.png") });
    await press(page.getByRole("button", { name: "Expand chart to fullscreen", exact: true }));
    await press(picker("SPACEX"));
    await press(dialog.getByRole("tab", { name: "Stocks", exact: true }));
    await press(dialog.getByRole("option", { name: /NVDAx/ }));
    await picker("NVDAx").waitFor();
    assert.ok(await full.evaluate((el, mobile) => mobile ? el.matches(":popover-open") : document.fullscreenElement === el, mobile));
    await press(page.getByRole("button", { name: "Exit chart fullscreen", exact: true }));
    await current("NVDAx");
    assert.deepEqual(errors, []);
    console.log(`${device}: token search, stars, ticker, history, fullscreen and stock/Pre-IPO regression passed`);
    await context.close();
  }
} catch (error) {
  if (activePage && !activePage.isClosed()) {
    await activePage.screenshot({ path: path.join(out, "failure.png") });
    console.log(await activePage.locator(".tr-info-bar").evaluate(el => Array.from(el.children).map(child => ({
      class: child.className, bounds: child.getBoundingClientRect().toJSON(),
    }))));
  }
  throw error;
} finally {
  await browser.close();
}
