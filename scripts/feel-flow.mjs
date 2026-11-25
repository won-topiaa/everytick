// An hour at the terminal, played by a script: not "does each screen draw" but "can the work be done, one thing
// after another, the way it is done". Every step is an action and what must be true after it; a step that does
// not come true within five seconds fails, and how long each took is written beside it (what a hand feels).
//
//   node scripts/feel-flow.mjs [origin] [desk|phone|both]      (default http://127.0.0.1:3100, both)
// Exit code 1 when a step failed. Results: /tmp/feel-flow.json
import { createRequire } from "node:module"; const require = createRequire(process.cwd() + "/");
const pw = require("playwright-core");
import fs from "node:fs";
const base = (process.argv[2] || "http://127.0.0.1:3100").replace(/\/$/, ""), which = process.argv[3] || "both";
const b = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const out = [];
const session = async (dev) => {
  const phone = dev === "phone";
  const ctx = await b.newContext(phone ? { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" } : { viewport: { width: 1440, height: 900 }, colorScheme: "dark", permissions: ["clipboard-read", "clipboard-write"] });
  await ctx.route("**/api/points/alpha/me", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"gate":false}' }));
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(String(e).slice(0, 140)));
  p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|status of (403|404|429)/.test(m.text())) errs.push("console: " + m.text().slice(0, 140)); });
  const step = async (name, act, expect, wait = 5000) => {
    const before = errs.length, t0 = Date.now(); let ok = false, note = "";
    try {
      await act();
      for (;;) { const r = await expect().catch((e) => String(e.message || e).split("\n")[0]); if (r === true) { ok = true; break; } note = typeof r === "string" ? r : ""; if (Date.now() - t0 > wait) break; await p.waitForTimeout(60); }
    } catch (e) { note = "could not act: " + String(e.message || e).split("\n")[0].slice(0, 120); }
    const ms = Date.now() - t0, wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth).catch(() => 0);
    const fresh = errs.slice(before);
    out.push({ dev, name, ok, ms, note: ok ? "" : note, errs: fresh, wide: wide > 1 ? wide : 0 });
    console.log(`${dev.padEnd(5)} ${(ok ? "ok" : "FAILED").padEnd(7)} ${String(ms).padStart(5)} ms  ${name}${ok ? "" : "  — " + note}${fresh.length ? "  ! " + fresh[0] : ""}${wide > 1 ? "  ! page " + wide + "px too wide" : ""}`);
    return ok;
  };
  return { ctx, p, step };
};
const drawings = (p) => p.evaluate(() => { let c = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/draw/i.test(k)) { try { const v = JSON.parse(localStorage.getItem(k)); c += Array.isArray(v) ? v.length : 0; } catch {} } } return c; });
const chartOn = (p) => p.locator(".wg.kind-chart .sympick-btn").first().innerText().then((t) => t.replace(/\s+/g, " ").trim()).catch(() => "");

if (which !== "phone") {
  const { ctx, p, step } = await session("desk");
  const canvas = () => p.locator(".wg.kind-chart canvas").last();
  await step("open the terminal on SOL: the chart has candles", () => p.goto(base + "/os?market=SOL", { waitUntil: "domcontentloaded" }), async () => (await p.locator(".wg.kind-chart .sdk-legend").innerText().catch(() => "")).length > 8 || "no legend yet", 15000);
  await step("the book has both sides", async () => {}, async () => (await p.locator(".wg.kind-book .book-row.ask").count()) > 3 && (await p.locator(".wg.kind-book .book-row.bid").count()) > 3 || "book rows missing", 10000);
  await step("switch to 15m bars", () => p.locator(".wg.kind-chart .toolbar button", { hasText: /^15m$/ }).first().click(), async () => /on/.test(await p.locator(".wg.kind-chart .toolbar button", { hasText: /^15m$/ }).first().getAttribute("class") || "") || "15m not selected");
  // the 15m bars arrive before a hand draws on them. (On a server just started they took over a second, and a line
  // drawn on the chart before they came was not kept: a known small fault, written down in the feel doc.)
  await p.waitForFunction(() => Number(document.querySelector(".wg.kind-chart .sdk-canvas-host")?.getAttribute("data-bars")) > 0, null, { timeout: 15000 }).catch(() => undefined); await p.waitForTimeout(600);
  let n0 = 0;
  await step("draw a trend line", async () => { n0 = await drawings(p); const cb = await canvas().boundingBox(); await p.locator(".tool-rail .rail-group button").first().click(); await p.mouse.move(cb.x + cb.width * 0.3, cb.y + cb.height * 0.5); await p.mouse.down(); await p.mouse.move(cb.x + cb.width * 0.5, cb.y + cb.height * 0.35, { steps: 6 }); await p.mouse.up(); }, async () => { const n = await drawings(p), bar = await p.locator(".sel-bar").count(); return n === n0 + 1 && bar > 0 || "drawings " + n0 + " → " + n + ", bar for the selected one: " + bar; });
  await step("copy it (Ctrl+C)", async () => { await canvas().focus(); await p.keyboard.press("Control+c"); }, async () => /Copied/.test(await p.locator(".tool-flash").innerText().catch(() => "")) || "nothing said it was copied");
  await step("go to BTC from the search field (Ctrl+K, BTC, Enter)", async () => { await p.keyboard.press("Control+k"); await p.keyboard.type("BTC"); await p.waitForTimeout(700); await p.keyboard.press("Enter"); }, async () => /BTC/.test(await chartOn(p)) || "chart is on " + (await chartOn(p)), 8000);
  await p.keyboard.press("Escape"); await p.waitForTimeout(1500); // BTC's own bars arrive; the wait is the script's, not the step's
  await step("paste the line on BTC (Ctrl+V)", async () => { n0 = await drawings(p); await canvas().click({ position: { x: 60, y: 60 } }); await p.keyboard.press("Control+v"); }, async () => (await drawings(p)) === n0 + 1 || "drawings " + n0 + " → " + (await drawings(p)));
  let pressed = "";
  await step("press a bid in the book: the ticket takes it as the limit price", async () => { const row = p.locator(".wg.kind-book .book-row.bid").nth(2); pressed = (await row.innerText()).split(/\s+/)[0].replace(/,/g, ""); await row.click(); }, async () => { const v = await p.locator(".wg.kind-order input[aria-label='Price']").inputValue().catch(() => ""); return parseFloat(v.replace(/,/g, "")) === parseFloat(pressed) || "price field \"" + v + "\", pressed " + pressed; });
  await step("the up arrow raises the price by a tick", async () => { await p.locator(".wg.kind-order input[aria-label='Price']").click(); await p.keyboard.press("ArrowUp"); }, async () => { const v = parseFloat((await p.locator(".wg.kind-order input[aria-label='Price']").inputValue()).replace(/,/g, "")); return v > parseFloat(pressed) || "still " + v; });
  await step("type a size: the ticket works out what it costs", async () => { await p.locator(".wg.kind-order input[aria-label='Size']").fill("0.01"); }, async () => /\$\s?[\d,]+(\.\d+)?/.test(await p.locator(".wg.kind-order").innerText()) || "no dollar figure on the ticket");
  let blocks = 0, added = "";
  await step("add the Whales block from the drawer", async () => { blocks = await p.locator(".wg").count(); await p.getByRole("button", { name: "Add block" }).first().click(); await p.keyboard.type("liquidation"); await p.waitForTimeout(500); await p.locator("[role=dialog] button", { hasText: /Liquidation/i }).first().click(); await p.waitForTimeout(600); added = await p.locator(".wg").last().evaluate((el) => [...el.classList].find((c) => c.startsWith("kind-"))); }, async () => (await p.locator(".wg").count()) === blocks + 1 || "blocks " + blocks + " → " + (await p.locator(".wg").count()));
  await step("remove it, then Undo", async () => { await p.locator(".wg." + added + " .wg-x").last().click(); await p.waitForTimeout(300); await p.locator(".ws-undo button").click(); }, async () => (await p.locator(".wg").count()) === blocks + 1 || "the block did not come back (" + added + ")");
  await step("a new board from a template", async () => { await p.locator(".os-add").click(); await p.locator(".os-menu [role=menuitem]", { hasText: /^Stocks Desk/ }).first().click(); }, async () => (await p.locator(".os-tabs .os-tab").count()) === 2 || "tabs " + (await p.locator(".os-tabs .os-tab").count()));
  await step("drag its tab to the first place", async () => { const tabs = p.locator(".os-tabs .os-tab"); const a = await tabs.nth(1).boundingBox(), z = await tabs.nth(0).boundingBox(); await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await p.mouse.down(); await p.mouse.move(a.x + a.width / 2 - 20, a.y + a.height / 2, { steps: 3 }); await p.mouse.move(z.x + 4, z.y + z.height / 2, { steps: 10 }); await p.mouse.up(); }, async () => /Stocks/.test(await p.locator(".os-tabs .os-tab").first().innerText()) || "first tab is " + (await p.locator(".os-tabs .os-tab").first().innerText()));
  await step("rename it with a double press", async () => { await p.locator(".os-tab.on > button[role=tab]").dblclick(); await p.locator(".os-rename").fill("My stocks"); await p.keyboard.press("Enter"); }, async () => /My stocks/.test(await p.locator(".os-tab.on").innerText()) || "tab reads " + (await p.locator(".os-tab.on").innerText()));
  await step("reload: the order and the name are kept", () => p.reload({ waitUntil: "domcontentloaded" }), async () => /My stocks/.test(await p.locator(".os-tabs .os-tab").first().innerText().catch(() => "")) || "first tab after reload: " + (await p.locator(".os-tabs .os-tab").first().innerText().catch(() => "")), 12000);
  await step("open a share's token board: its chart has candles", () => p.goto(base + "/os?token=Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", { waitUntil: "domcontentloaded" }), async () => (await p.locator(".sdk-legend").first().innerText().catch(() => "")).length > 8 || "no legend yet", 20000);
  let dotted = "";
  const ticketText = () => p.locator(".wg.kind-order, .w-order").first().innerText().then((t) => t.replace(/\s+/g, " ")).catch(() => "");
  await step("type 1.5 SOL to buy: the ticket says what it buys", async () => { await p.locator(".wg input[inputmode=decimal]").first().fill("1.5"); await p.waitForTimeout(1200); dotted = await ticketText(); }, async () => dotted.length > 20 || "nothing on the ticket");
  // what it buys, to two figures: the quote moves a little between the two readings, a tenfold error does not
  const gets = (t) => { const m = /You get ([\d.,]+)/.exec(t); return m ? parseFloat(m[1].replace(/,/g, "")) : NaN; };
  await step("1,5 is read as the same one and a half, not fifteen", async () => { const f = p.locator(".wg input[inputmode=decimal]").first(); await f.fill(""); await f.type("1,5"); await p.waitForTimeout(1200); }, async () => { const a = gets(dotted), z = gets(await ticketText()); return Math.abs(z / a - 1) < 0.05 || "1.5 buys " + a + ", 1,5 buys " + z; });
  await step("the Agent button in the bar opens the agent's board", () => p.locator(".os-bar .os-agent").click(), async () => (await p.locator(".wg.kind-agent:visible").count()) > 0 && (await p.locator(".wg.kind-order:visible").count()) > 0 && (await p.locator(".os-bar .os-agent[aria-pressed=true]").count()) > 0 || "no agent board");
  await step("pressed again, it is the same board, not a second one", async () => { await p.locator(".os-tabs .os-tab").first().locator("button[role=tab]").click(); await p.waitForTimeout(200); await p.locator(".os-bar .os-agent").click(); }, async () => (await p.locator(".os-tabs .os-tab", { hasText: /^Agent/ }).count()) === 1 || "agent boards: " + (await p.locator(".os-tabs .os-tab", { hasText: /^Agent/ }).count()));
  await ctx.close();
}

if (which !== "desk") {
  const { ctx, p, step } = await session("phone");
  await step("open the terminal on SOL: the chart has candles", () => p.goto(base + "/os?market=SOL", { waitUntil: "domcontentloaded" }), async () => (await p.locator(".sdk-legend").first().innerText().catch(() => "")).length > 8 || "no legend yet", 15000);
  const dock = (re) => p.locator("nav.os-dock button", { hasText: re }).first();
  await step("the Order book tab shows both sides", () => dock(/book/i).tap(), async () => (await p.locator(".wg:not([hidden]) .book-row.ask").count()) > 3 && (await p.locator(".wg:not([hidden]) .book-row.bid").count()) > 3 || "book rows missing", 8000);
  await step("back to the chart", () => dock(/chart/i).tap(), async () => (await p.locator(".wg:not([hidden]) .sdk-legend").count()) > 0 || "chart not shown");
  await step("Trade opens the ticket", () => p.locator(".os-trade").tap(), async () => (await p.locator(".os-sheet.os-ticket:visible").count()) > 0 || "no sheet");
  await step("type a size", () => p.locator(".os-sheet.os-ticket input[aria-label='Size']").fill("0.5"), async () => (await p.locator(".os-sheet.os-ticket input[aria-label='Size']").inputValue()) === "0.5" || "not typed");
  await step("Back closes the ticket and stays on the terminal", () => p.goBack({ waitUntil: "commit", timeout: 3000 }).catch(() => {}), async () => /\/os/.test(p.url()) && (await p.locator(".os-sheet.os-ticket:visible").count()) === 0 || (/\/os/.test(p.url()) ? "the sheet stayed open" : "left for " + p.url()));
  await step("Trade again: the size typed is still there", () => p.locator(".os-trade").tap(), async () => (await p.locator(".os-sheet.os-ticket input[aria-label='Size']").inputValue().catch(() => "")) === "0.5" || "the size was lost");
  await step("Back again, then the block drawer opens", async () => { await p.goBack({ waitUntil: "commit", timeout: 3000 }).catch(() => {}); await p.waitForTimeout(500); await p.getByRole("button", { name: "Add block" }).first().tap(); }, async () => (await p.locator("[role=dialog]:visible").count()) > 0 || "no drawer");
  await step("Back closes the drawer", () => p.goBack({ waitUntil: "commit", timeout: 3000 }).catch(() => {}), async () => /\/os/.test(p.url()) && (await p.locator("[role=dialog]:visible").count()) === 0 || "the drawer stayed, or the page left");
  // the agent has a way in that is always in sight; on a phone its board opens on the agent itself
  await step("the Agent button in the bar opens the agent", () => p.locator(".os-bar .os-agent").tap(), async () => (await p.locator(".wg.kind-agent:visible").count()) > 0 && (await p.locator(".os-bar .os-agent[aria-pressed=true]").count()) > 0 || "on screen: " + (await p.locator(".wg:visible").first().evaluate((el) => [...el.classList].find((c) => c.startsWith("kind-"))).catch(() => "nothing")));
  await step("back to the trading board from the list of boards", async () => { await p.locator(".os-tab.on button[role=tab]").tap(); await p.waitForTimeout(300); await p.locator(".os-rows button", { hasText: /^Trade/ }).first().tap(); }, async () => (await p.locator(".wg:visible .sdk-legend").count()) > 0 || "the chart is not back");
  // a phone shows one block: the block just added has to be that one, or it is on the board and nowhere to be seen
  await step("add a block from the drawer: it is the block on screen", async () => { await p.getByRole("button", { name: "Add block" }).first().tap(); await p.waitForTimeout(500); await p.locator("[role=dialog] button", { hasText: /^Your agent/ }).first().tap(); }, async () => (await p.locator(".wg.kind-agent:visible").count()) > 0 || "on screen: " + (await p.locator(".wg:visible").first().evaluate((el) => [...el.classList].find((c) => c.startsWith("kind-"))).catch(() => "nothing")));
  await step("the board's menu has Rename and the two moves", () => p.locator(".os-tab.on .os-more").tap(), async () => { const t = (await p.locator(".os-menu [role=menuitem]").allInnerTexts()).join("|"); const n = await p.locator(".os-tabs .os-tab").count(); return /Rename/.test(t) && (n < 2 || /Move left/.test(t)) || "boards " + n + ", menu: " + t.replace(/\n[^|]*/g, "").slice(0, 120); });
  await ctx.close();
}
await b.close();
fs.writeFileSync("/tmp/feel-flow.json", JSON.stringify(out, null, 1));
const bad = out.filter((s) => !s.ok), slow = out.filter((s) => s.ok && s.ms > 1500);
console.log(`\n${out.length} steps · ${bad.length} failed · ${slow.length} took over 1.5 s${slow.length ? " (" + slow.map((s) => s.name.slice(0, 28) + " " + s.ms + " ms").join("; ") + ")" : ""} · /tmp/feel-flow.json`);
process.exit(bad.length ? 1 : 0);
