// Checks the ticket's exit ideas in the real app (owner, 29 Nov 2026: suggest a take-profit and a stop-loss, and work
// out the reward to risk), with deterministic local feeds (no trading services are contacted; no wallet). At 1280x900
// by mouse (the ticket a block) and 390x844 by touch (the ticket a sheet from "Trade BTC"), on a Trade board with a
// chart and an order ticket: turns on TP/SL, reads the stop
// ideas (below the entry for a long, above it for a short), puts the nearest stop and the 2R target into the ticket,
// and checks the fields, that the chosen ideas are marked, and the summary (1 : 2 with its bar, break-even 33%, risk
// and reward in dollars with a size). The ideas carry plain names ("2× your risk", not "2R"; owner, 29 Nov 2026: "more
// user-friendly"). Saves pictures.
//
//   node --experimental-strip-types scripts/check-exit-ideas.mjs http://127.0.0.1:PORT OUTPUT_DIR
//
// The browser is Playwright's own Chromium, or one already running with --remote-debugging-port when CDP_URL is set.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const [origin, out] = process.argv.slice(2);
if (!/^https?:\/\/[\w.:-]+$/.test(origin) || !out) throw Error("Usage: node --experimental-strip-types scripts/check-exit-ideas.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });
const now = Math.floor(1795782000 / 3600) * 3600, mark = 61645;
const market = { symbol: "BTC", name: "Bitcoin", mark, mid: mark, oracle: mark, prev: mark / 1.01, change: .01, openInterest: 10000, volume: 1e8,
  category: "Crypto", tags: ["featured"], dp: 2, tick: .01, maxLeverage: 20, funding: .0001, fundingInterval: 3600 };
const bars = sec => Array.from({ length: 200 }, (_, i) => {
  const price = n => mark * (1 + .01 * Math.sin(n / 9) + .004 * Math.cos(n / 2));
  const open = price(i - 1), close = price(i);
  return { time: now - (199 - i) * sec, open, high: Math.max(open, close) + 40, low: Math.min(open, close) - 40, close, baseVolume: 6, volume: 6 * close, count: 12 };
});
// a narrow ticket block (the ideas in one column), a wide one (two columns, as most desktops show it) and a phone
const layouts = [
  { kind: "desktop", viewport: { width: 1280, height: 900 }, ticketW: 4 },
  { kind: "desktop-wide", viewport: { width: 1600, height: 1000 }, ticketW: 6 },
  { kind: "mobile", viewport: { width: 390, height: 844 }, mobile: true, ticketW: 4 },
];
const browser = process.env.CDP_URL ? await chromium.connectOverCDP(process.env.CDP_URL) : await chromium.launch();
const results = [];
try {
  for (const { kind, viewport, mobile = false, ticketW } of layouts) {
    const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 2, serviceWorkers: "block", locale: "ko-KR" });
    await context.addInitScript(({ now, ticketW }) => {
      const ws = { id: "ws-exits", name: "Trading", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: now * 1000, updatedAt: now * 1000,
        widgets: [{ id: "chart", kind: "chart", link: "a", x: 0, y: 0, w: 8, h: 12, props: { interval: 3600 } }, { id: "ticket", kind: "order", link: "a", x: 8, y: 0, w: ticketW, h: 20 }] };
      localStorage.setItem("et-ws:" + ws.id, JSON.stringify(ws));
      localStorage.setItem("os-boards", JSON.stringify([ws.id])); localStorage.setItem("os-board", ws.id); localStorage.setItem("os-phone-start", "board");
      localStorage.setItem("os-look", "night"); localStorage.setItem("et-chart-studies", "[]");
      localStorage.setItem("et-venue-guide-v1:trade", JSON.stringify({ step: 0, closed: true }));
    }, { now, ticketW });
    await context.routeWebSocket("**/*", ws => ws.close());
    await context.route("**/*", async route => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (u.origin === origin && !p.startsWith("/api/")) return route.continue();
      const book = { bids: [[mark - 1, 10]], asks: [[mark + 1, 10]], mid: mark };
      if (p === "/api/live/stream") return route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify({ type: "hello", ready: true, markets: [market], market, book, trades: [] }) + "\n\n" });
      if (p.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
      const sec = Number(u.searchParams.get("interval") || 3600);
      const json = p === "/api/live/markets" ? { ready: true, markets: [market], rows: [] } : p === "/api/live/book" ? { book, trades: [] }
        : p.endsWith("/candles") ? { symbol: "BTC", interval: sec, cols: u.searchParams.has("before") ? encodeCandles([]) : encodeCandles(bars(sec)), more: false, feed: "trades" }
        : p.includes("releases") ? { indicators: [], schedule: [] } : p.includes("whales") ? { rows: [], whales: [] }
        : p.includes("liqmap") ? { map: [], positions: [] } : { items: [], rows: [], markets: [], venues: [] };
      return route.fulfill({ json });
    });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(15000);
    await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
    const press = async l => { if (mobile) await l.tap(); else await l.click(); };
    // a phone opens the ticket as a sheet from the "Trade BTC" button; a desktop board shows it as a block
    if (mobile) { await page.locator(".os-trade").waitFor(); await press(page.locator(".os-trade")); }
    const ticket = mobile ? page.getByRole("dialog", { name: "Trade BTC" }) : page.locator('[data-block-id="ticket"]');
    await ticket.waitFor();
    const num = t => Number(String(t).replace(/[^0-9.]/g, ""));
    const ideas = ticket.locator('[aria-label="Exit ideas"]');
    const side = async which => {
      await press(ticket.getByRole("group", { name: "Order direction" }).getByRole("button", { name: which }));
      await page.waitForTimeout(150);
    };
    await press(ticket.getByText("Take profit / Stop loss"));
    await ideas.waitFor();
    await ideas.locator(".exit-chip").first().waitFor();
    const read = () => ideas.evaluate(el => ({
      rows: [...el.querySelectorAll(".exit-group")].map(r => ({ head: r.querySelector(".exit-group-head > span")?.textContent, note: r.querySelector(".exit-group-head small")?.textContent ?? null,
        chips: [...r.querySelectorAll(".exit-chip")].map(c => ({ label: c.querySelector(".exit-chip-name").childNodes[0].textContent.trim(), price: c.querySelector(".exit-chip-val b").textContent, on: c.getAttribute("aria-pressed") === "true" })) })),
      sum: el.querySelector(".exit-sum")?.textContent ?? null,
      ratio: el.querySelector(".exit-ratio")?.textContent ?? null,
      bar: !!el.querySelector(".exit-bar .exit-bar-risk") && !!el.querySelector(".exit-bar .exit-bar-reward"),
      note: el.querySelector(".exit-note")?.textContent ?? null,
    }));
    assert.match((await read()).note ?? "", /Pick a stop loss/, `${kind}: with no stop yet it says what to do`);
    const result = { kind };
    for (const which of ["Long", "Short"]) {
      await side(which);
      // the ticket's own entry: the order's reference price
      let s = await read();
      const [stopRow, targetRow] = s.rows;
      assert.deepEqual([stopRow.head, targetRow.head], ["Stop loss", "Take profit"]);
      assert.ok(stopRow.chips.length >= 1 && targetRow.chips.some(c => c.label === "2× your risk"), `${kind} ${which}: ideas ${JSON.stringify(s.rows)}`);
      assert.ok([...stopRow.chips, ...targetRow.chips].every(c => !/\bATR\b|^\d(\.\d)?R$/.test(c.label)), `${kind} ${which}: plain names ${JSON.stringify(s.rows)}`);
      const nearest = stopRow.chips[0];
      await press(ideas.locator(".exit-group").first().locator(".exit-chip").first());
      const slField = ticket.getByRole("textbox", { name: "Stop loss price" });
      assert.equal(num(await slField.inputValue()), num(nearest.price), `${kind} ${which}: the stop went into the ticket`);
      const slVal = num(await slField.inputValue());
      assert.ok(which === "Long" ? slVal < mark : slVal > mark, `${kind} ${which}: the stop is on the losing side of ${mark}`);
      s = await read();
      assert.ok(s.rows[0].chips[0].on, `${kind} ${which}: the stop in the ticket is marked`);
      assert.match(s.rows[1].note ?? "", /your stop/, `${kind} ${which}: targets say what they are measured to`);
      const two = s.rows[1].chips.find(c => c.label === "2× your risk");
      await press(ideas.locator(".exit-group").nth(1).locator(".exit-chip", { hasText: "2× your risk" }).first());
      const tpVal = num(await ticket.getByRole("textbox", { name: "Take profit price" }).inputValue());
      assert.equal(tpVal, num(two.price), `${kind} ${which}: the 2x target went into the ticket`);
      s = await read();
      assert.ok(s.rows[1].chips.find(c => c.label === "2× your risk").on, `${kind} ${which}: the target in the ticket is marked`);
      assert.equal(s.ratio, "1 : 2", `${kind} ${which}: risk to reward (${s.sum})`);
      assert.ok(s.bar, `${kind} ${which}: the risk and reward bar`);
      assert.match(s.sum ?? "", /Breaks even if 33% of trades like this win/);
      result[which] = { stop: slVal, target: tpVal, summary: s.sum };
    }
    // the short's stop and 2x target are in the ticket and marked: a picture with the summary in view
    await ideas.locator(".exit-sum").evaluate(el => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(150);
    await ticket.screenshot({ path: path.join(out, `${kind}-picked.png`), animations: "disabled" });
    // with a size the summary says what is at risk and to be won
    const size = ticket.getByRole("textbox", { name: "Size" });
    await size.fill("100");
    await page.waitForTimeout(300);
    const s = await read();
    assert.match(s.sum ?? "", /Risk \$[\d,]+\.\d\d/, `${kind}: risk in dollars (${s.sum})`);
    assert.match(s.sum ?? "", /Reward \$[\d,]+\.\d\d/, `${kind}: reward in dollars (${s.sum})`);
    result.withSize = s.sum;
    await ticket.screenshot({ path: path.join(out, `${kind}-ticket.png`), animations: "disabled" });
    await ideas.locator(".exit-sum").evaluate(el => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(150);
    await ticket.screenshot({ path: path.join(out, `${kind}-sized.png`), animations: "disabled" });
    result.columns = await ideas.locator(".exit-grid").first().evaluate(g => getComputedStyle(g).gridTemplateColumns.split(" ").length);
    result.overflow = await ideas.evaluate(el => [...el.querySelectorAll(".exit-chip")].some(c => c.scrollWidth > c.clientWidth + 1 || c.getBoundingClientRect().right > el.getBoundingClientRect().right + 1));
    assert.equal(result.overflow, false, `${kind}: every idea fits its button`);
    assert.deepEqual(errors, []);
    results.push(result);
    await context.close();
  }
  await writeFile(path.join(out, "exit-ideas.json"), JSON.stringify(results, null, 2));
  for (const r of results) console.log(r.kind.padEnd(12), "cols", r.columns, "long SL", r.Long.stop, "TP", r.Long.target, "| short SL", r.Short.stop, "TP", r.Short.target, "|", r.withSize);
} finally { await browser.close(); }
