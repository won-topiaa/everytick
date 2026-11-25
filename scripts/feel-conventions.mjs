// What a trader's hands already know. Each line below is a habit carried over from TradingView, Binance,
// Hyperliquid or the browser itself, and a probe that tries it here the way a hand would. A habit that is not met
// is not a bug in what was built: it is something nobody wrote down. This file is where they are written down.
//
//   node scripts/feel-conventions.mjs [origin] [desk|phone|both]      (default http://127.0.0.1:3100, both)
// Prints one line a habit: ok, MISSING (with what happened instead), or n/a when the probe could not be set up.
// Results: /tmp/feel-conventions.json
import { createRequire } from "node:module"; const require = createRequire(process.cwd() + "/");
const pw = require("playwright-core");
import fs from "node:fs";
const base = (process.argv[2] || "http://127.0.0.1:3100").replace(/\/$/, ""), which = process.argv[3] || "both";
const b = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const out = [];
const open = async (dev, path = "/os?market=SOL") => {
  const phone = dev === "phone";
  const ctx = await b.newContext(phone ? { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" } : { viewport: { width: 1440, height: 900 }, colorScheme: "dark", permissions: ["clipboard-read", "clipboard-write"] });
  await ctx.route("**/api/points/alpha/me", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"gate":false}' }));
  const p = await ctx.newPage(); p.errs = []; p.on("pageerror", (e) => p.errs.push(String(e).slice(0, 140)));
  await p.goto(base + path, { waitUntil: "domcontentloaded" }); await p.waitForTimeout(7000);
  return { ctx, p };
};
const check = async (dev, from, habit, fn) => {
  let r; try { r = await fn(); } catch (e) { r = { ok: null, note: "probe failed: " + String(e.message || e).split("\n")[0].slice(0, 110) }; }
  out.push({ dev, from, habit, ...r });
  console.log(`${dev.padEnd(5)} ${(r.ok === true ? "ok" : r.ok === false ? "MISSING" : "n/a").padEnd(8)} ${habit}${r.note ? "  — " + r.note : ""}`);
};
const active = (p) => p.evaluate(() => { const a = document.activeElement; return a ? a.tagName.toLowerCase() + "." + (a.className || "") + " " + (a.getAttribute("placeholder") || a.getAttribute("aria-label") || "") : "none"; });

if (which !== "phone") {
  const { ctx, p } = await open("desk");
  // ---- the bar and the board
  await check("desk", "browser, TradingView", "Ctrl+K puts the cursor in the search field", async () => { await p.keyboard.press("Control+k"); const a = await active(p); await p.keyboard.press("Escape"); return { ok: /os-ask|Ask/.test(a), note: a.slice(0, 60) }; });
  await check("desk", "TradingView, Binance", "/ puts the cursor in the search field", async () => { await p.locator(".os-board").click({ position: { x: 5, y: 5 } }).catch(() => {}); await p.keyboard.press("/"); const a = await active(p); await p.keyboard.press("Escape"); return { ok: /os-ask|Ask/.test(a), note: a.slice(0, 60) }; });
  await check("desk", "TradingView", "typing a ticker in the search field and Enter opens that market", async () => {
    await p.keyboard.press("Control+k"); await p.keyboard.type("BTC"); await p.waitForTimeout(900); await p.keyboard.press("Enter"); await p.waitForTimeout(2500);
    const t = await p.locator(".wg.kind-chart .sympick-btn").first().innerText().catch(() => ""); await p.keyboard.press("Escape");
    return { ok: /BTC/.test(t), note: "chart shows " + t.replace(/\n/g, " ").slice(0, 30) };
  });
  await check("desk", "browser", "Escape closes the block drawer", async () => { await p.getByRole("button", { name: "Add block" }).first().click(); await p.waitForTimeout(500); const was = await p.locator("[role=dialog], .drawer").count(); await p.keyboard.press("Escape"); await p.waitForTimeout(400); const now = await p.locator("[role=dialog]:visible, .drawer:visible").count(); return { ok: was > 0 && now === 0, note: was + " open, " + now + " after Escape" }; });
  await check("desk", "browser", "a press outside closes the board menu", async () => { await p.locator(".os-tab.on .os-more").click(); await p.waitForTimeout(300); const was = await p.locator(".os-menu").count(); await p.mouse.click(700, 500); await p.waitForTimeout(300); return { ok: was > 0 && (await p.locator(".os-menu").count()) === 0 }; });
  await check("desk", "browser tabs, TradingView", "a double press on a board's tab renames it", async () => { await p.locator(".os-tab.on > button[role=tab]").dblclick(); await p.waitForTimeout(400); const n = await p.locator("input.os-rename").count(); await p.keyboard.press("Escape"); return { ok: n > 0, note: n ? "" : "nothing opened" }; });
  await check("desk", "every editor", "a block removed can be brought back (Undo, or Ctrl+Z)", async () => {
    const n0 = await p.locator(".wg").count(); await p.locator(".wg.kind-book .wg-x").first().click(); await p.waitForTimeout(600); const n1 = await p.locator(".wg").count();
    const undo = p.locator("button", { hasText: /^Undo$/ }).first(); let how = "";
    if (await undo.count()) { await undo.click(); how = "Undo button"; } else { await p.keyboard.press("Control+z"); how = "Ctrl+Z"; }
    await p.waitForTimeout(800); const n2 = await p.locator(".wg").count();
    return { ok: n1 === n0 - 1 && n2 === n0, note: `${n0} → ${n1} → ${n2} (${how})` };
  });
  // ---- the book and the ticket
  // from the board as it ships: what the probes above did to it (a block taken off, a board renamed) must not decide these
  await p.evaluate(() => localStorage.clear());
  await p.goto(base + "/os?market=SOL", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(7000);
  await check("desk", "Binance, Hyperliquid", "a press on a price in the book puts it in the ticket as a limit price", async () => {
    const row = p.locator(".wg.kind-book .book-row.bid").nth(3); const price = (await row.locator("span").first().innerText()).trim(); await row.click(); await p.waitForTimeout(600);
    const vals = await p.locator(".wg.kind-order input.mono").evaluateAll((els) => els.map((e) => e.value)); return { ok: vals.some((v) => v !== "" && parseFloat(v.replace(/,/g, "")) === parseFloat(price.replace(/,/g, ""))), note: "pressed " + price + ", ticket fields " + JSON.stringify(vals.slice(0, 3)) };
  });
  await check("desk", "Binance, Hyperliquid", "the up arrow in a price field raises it by one tick", async () => {
    // the price field is shown for a limit order only; the fields of take profit and stop loss are other fields
    await p.locator(".wg.kind-order button", { hasText: /^Limit$/ }).first().click(); await p.waitForTimeout(300);
    const f = p.locator(".wg.kind-order input[aria-label='Price']").first(); if (!(await f.count()) || !(await f.isVisible())) return { ok: null, note: "no price field shown" };
    await f.click(); const v0 = await f.inputValue(); await p.keyboard.press("ArrowUp"); const v1 = await f.inputValue(); return { ok: v1 !== v0 && parseFloat(v1.replace(/,/g, "")) > parseFloat(v0.replace(/,/g, "") || "0"), note: v0 + " → " + v1 };
  });
  await check("desk", "every calculator", "a size typed with a comma for the decimal point is understood", async () => { const f = p.locator(".wg.kind-order input[aria-label='Size']").first(); await f.fill(""); await f.type("1,5"); const v = await f.inputValue(); return { ok: /^1[.,]5$/.test(v) && parseFloat(v.replace(",", ".")) === 1.5, note: "field shows \"" + v + "\"" }; });
  await check("desk", "spreadsheets", "a size pasted with thousands separators (1,234.5) is understood", async () => { const f = p.locator(".wg.kind-order input[aria-label='Size']").first(); await f.fill(""); await f.click(); await p.evaluate(() => navigator.clipboard.writeText("1,234.5")); await p.keyboard.press("Control+v"); await p.waitForTimeout(200); const v = await f.inputValue(); await f.fill(""); return { ok: parseFloat(v.replace(/,/g, "")) === 1234.5, note: "field shows \"" + v + "\"" }; });
  await check("desk", "every form", "Tab from the size field lands on the next control of the ticket, not elsewhere", async () => { const f = p.locator(".wg.kind-order input[aria-label='Size']").first(); await f.click(); await p.keyboard.press("Tab"); const inside = await p.evaluate(() => !!document.activeElement?.closest(".wg.kind-order")); return { ok: inside, note: await active(p).then((a) => a.slice(0, 50)) }; });
  // ---- the chart
  const canvas = p.locator(".wg.kind-chart canvas").last(); const cb = await canvas.boundingBox();
  const bars = () => p.evaluate(() => (document.querySelector(".wg.kind-chart .sdk-legend")?.textContent || "").slice(0, 60));
  await check("desk", "TradingView", "the wheel over the chart zooms it", async () => { const shot = () => canvas.screenshot().then((s) => s.length); const a = await shot(); await p.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2); await p.mouse.wheel(0, -600); await p.waitForTimeout(500); const z = await shot(); await p.mouse.wheel(0, 600); return { ok: a !== z }; });
  await check("desk", "TradingView", "a right press on the chart opens its own menu", async () => { await p.mouse.click(cb.x + cb.width * 0.5, cb.y + cb.height * 0.5, { button: "right" }); await p.waitForTimeout(400); const items = await p.locator(".flyout.ctx [role=menuitem], .flyout.ctx button").allInnerTexts(); await p.keyboard.press("Escape"); await p.mouse.click(cb.x + 20, cb.y + cb.height * 0.2); return { ok: items.length > 0, note: items.map((t) => t.split("\n")[0]).slice(0, 6).join(" | ") }; });
  await check("desk", "TradingView", "a double press on the price scale fits the chart again", async () => {
    await p.mouse.move(cb.x + cb.width - 20, cb.y + cb.height * 0.3); await p.mouse.down(); await p.mouse.move(cb.x + cb.width - 20, cb.y + cb.height * 0.6, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(300);
    const stretched = await canvas.screenshot().then((s) => s.length); await p.mouse.dblclick(cb.x + cb.width - 20, cb.y + cb.height * 0.4); await p.waitForTimeout(500); const after = await canvas.screenshot().then((s) => s.length);
    return { ok: stretched !== after, note: stretched === after ? "the scale stayed stretched" : "" };
  });
  await check("desk", "TradingView", "Delete removes the selected drawing; Ctrl+Z brings it back", async () => {
    const n = () => p.evaluate(() => { let c = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/draw/i.test(k)) { try { const v = JSON.parse(localStorage.getItem(k)); c += Array.isArray(v) ? v.length : 0; } catch {} } } return c; });
    await p.locator(".tool-rail .rail-group button").first().click(); await p.mouse.move(cb.x + cb.width * 0.3, cb.y + cb.height * 0.5); await p.mouse.down(); await p.mouse.move(cb.x + cb.width * 0.5, cb.y + cb.height * 0.35, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(400);
    const a = await n(); await canvas.focus(); await p.keyboard.press("Delete"); await p.waitForTimeout(300); const d = await n(); await p.keyboard.press("Control+z"); await p.waitForTimeout(300); const u = await n();
    return { ok: a >= 1 && d === a - 1 && u === a, note: `${a} → ${d} → ${u}` };
  });
  await check("desk", "TradingView", "a drawing is copied and pasted (Ctrl+C, Ctrl+V)", async () => {
    const n = () => p.evaluate(() => { let c = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/draw/i.test(k)) { try { const v = JSON.parse(localStorage.getItem(k)); c += Array.isArray(v) ? v.length : 0; } catch {} } } return c; });
    await p.mouse.click(cb.x + cb.width * 0.4, cb.y + cb.height * 0.425); await p.waitForTimeout(300); if (!(await p.locator(".sel-bar").count())) return { ok: null, note: "could not select the line" };
    const a = await n(); await p.keyboard.press("Control+c"); await p.keyboard.press("Control+v"); await p.waitForTimeout(400); return { ok: (await n()) === a + 1 };
  });
  // ---- lists
  await check("desk", "Binance, Hyperliquid", "a press on a column's name sorts the markets by it", async () => {
    await p.goto(base + "/os?add=markets", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(6000);
    const blk = p.locator(".wg.kind-markets").first(); if (!(await blk.count())) return { ok: null, note: "no Markets block" };
    const first = () => blk.locator(".srow:not(.head)").first().innerText().then((t) => t.split("\n").filter((x) => x.trim()).slice(0, 2).join(" ")).catch(() => "");
    const heads = blk.locator(".srow.head button.sort"); const hn = await heads.count(); if (!hn) return { ok: false, note: "no column names to press" };
    const a = await first(); await heads.nth(Math.min(2, hn - 1)).click(); await p.waitForTimeout(500); const z = await first(); await heads.nth(Math.min(2, hn - 1)).click(); await p.waitForTimeout(500); const y = await first();
    return { ok: a !== z || z !== y, note: `first row ${a} → ${z} → ${y}` };
  });
  await check("desk", "every table", "a number on screen can be selected and copied", async () => { const sel = await p.evaluate(() => { const el = document.querySelector(".wg.kind-markets .mono, .wg .mono"); return el ? getComputedStyle(el).userSelect : "?"; }); return { ok: sel !== "none", note: "user-select: " + sel }; });
  console.log("desk errors", p.errs.slice(0, 3)); await ctx.close();
}

if (which !== "desk") {
  const { ctx, p } = await open("phone");
  await check("phone", "Android", "pulling down on the terminal does not reload the page", async () => { const v = await p.evaluate(() => [getComputedStyle(document.documentElement).overscrollBehaviorY, getComputedStyle(document.body).overscrollBehaviorY]); return { ok: v.some((x) => x === "none" || x === "contain"), note: "html " + v[0] + ", body " + v[1] }; });
  await check("phone", "Android", "Back closes the trade sheet and stays on the terminal", async () => {
    await p.locator(".os-trade").tap(); await p.waitForTimeout(700); const was = await p.locator(".os-sheet.os-ticket:visible").count();
    await p.goBack({ waitUntil: "commit", timeout: 4000 }).catch(() => {}); await p.waitForTimeout(900);
    const on = /\/os/.test(p.url()), shut = (await p.locator(".os-sheet.os-ticket:visible").count()) === 0;
    if (!on) { await p.goto(base + "/os?market=SOL", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(6000); }
    return { ok: was > 0 && on && shut, note: was ? (on ? (shut ? "" : "the sheet stayed open") : "left the terminal for " + p.url().replace(base, "").slice(0, 30)) : "the sheet did not open" };
  });
  await check("phone", "Android", "Back closes the block drawer and stays on the terminal", async () => {
    await p.getByRole("button", { name: "Add block" }).first().tap(); await p.waitForTimeout(700); const was = await p.locator("[role=dialog]:visible").count();
    await p.goBack({ waitUntil: "commit", timeout: 4000 }).catch(() => {}); await p.waitForTimeout(900);
    const on = /\/os/.test(p.url()), shut = (await p.locator("[role=dialog]:visible").count()) === 0;
    if (!on) { await p.goto(base + "/os?market=SOL", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(6000); } else if (!shut) await p.keyboard.press("Escape");
    return { ok: was > 0 && on && shut, note: was ? (on ? (shut ? "" : "the drawer stayed open") : "left the terminal") : "the drawer did not open" };
  });
  await check("phone", "every trading app", "number fields bring up the number keys", async () => { await p.locator(".os-trade").tap(); await p.waitForTimeout(700); const modes = await p.locator(".os-sheet.os-ticket input:not([type=checkbox]):not([type=range])").evaluateAll((els) => els.map((e) => (e.getAttribute("aria-label") || e.placeholder || "?") + ":" + (e.inputMode || e.type))); await p.keyboard.press("Escape"); const bad = modes.filter((m) => !/decimal|numeric|number/.test(m)); return { ok: modes.length > 0 && !bad.length, note: bad.length ? "plain keys for " + bad.join(", ") : modes.length + " fields" }; });
  await check("phone", "every app", "a list keeps its place when its tab is left and come back to", async () => {
    const tabs = p.locator("nav.os-dock button"); const n = await tabs.count(); if (n < 2) return { ok: null, note: "one block only" };
    const names = await tabs.allInnerTexts(); const at = names.findIndex((t) => /book|whale|position|news/i.test(t)); if (at < 0) return { ok: null, note: "no list block in " + names.join(",") };
    await tabs.nth(at).tap(); await p.waitForTimeout(1500);
    const scrolled = await p.evaluate(() => { const els = [...document.querySelectorAll(".wg:not([hidden]) *")].filter((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)); // the first that really moves: a list drawn from its end (column-reverse) counts down from 0 and one with too little in it does not move
      for (const el of els) { el.scrollTop = 120; if (el.scrollTop > 60) { el.setAttribute("data-probe", "1"); return el.scrollTop; } el.scrollTop = 0; } return null; });
    if (scrolled == null) return { ok: null, note: "nothing to scroll in " + names[at] };
    await tabs.nth(at === 0 ? 1 : 0).tap(); await p.waitForTimeout(800); await tabs.nth(at).tap(); await p.waitForTimeout(800);
    const back = await p.evaluate(() => { const el = document.querySelector("[data-probe='1']"); return el ? el.scrollTop : -1; });
    return { ok: Math.abs(back - scrolled) < 20, note: names[at] + ": " + scrolled + " → " + back };
  });
  console.log("phone errors", p.errs.slice(0, 3)); await ctx.close();
}

// ---- round two (18 Nov 2026): the habits the first list left out
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
if (which !== "phone") {
  const { ctx, p } = await open("desk");
  const chartOn = () => p.locator(".wg.kind-chart .sympick-btn").first().innerText().then((t) => t.replace(/\s+/g, " ").trim()).catch(() => "");
  await check("desk", "every menu", "Escape closes the market picker", async () => { await p.locator(".wg.kind-chart .sympick-btn").first().click(); await p.waitForTimeout(400); const was = await p.locator(".sympick-pop").count(); await p.keyboard.press("Escape"); await p.waitForTimeout(300); return { ok: was === 1 && (await p.locator(".sympick-pop").count()) === 0, note: was + " open, " + (await p.locator(".sympick-pop").count()) + " after Escape" }; });
  await check("desk", "every search box", "the arrow keys move through the market picker's list and Enter picks", async () => {
    await p.locator(".wg.kind-chart .sympick-btn").first().click(); await p.waitForTimeout(500);
    const rows = await p.locator(".sympick-list button b").allInnerTexts(); await p.keyboard.press("ArrowDown"); await p.keyboard.press("ArrowDown"); await p.keyboard.press("Enter"); await p.waitForTimeout(900);
    const now = await chartOn(); await p.keyboard.press("Escape"); return { ok: rows.length > 2 && now.includes(rows[2]), note: "third row was " + rows[2] + ", chart is on " + now };
  });
  await check("desk", "Solana wallets, explorers", "a token's address pasted in search opens that token", async () => { await p.keyboard.press("Control+k"); await p.keyboard.type(JUP); await p.keyboard.press("Enter"); await p.waitForTimeout(4500); const t = await p.locator(".os-tab.on").innerText().catch(() => ""); const any = await p.locator(".wg .sympick-btn").allInnerTexts(); await p.keyboard.press("Escape"); return { ok: /JUP/.test(t) || any.some((x) => /JUP/.test(x)), note: "board shown: " + t.replace(/\s+/g, " ").slice(0, 30) }; });
  await check("desk", "Solana wallets, explorers", "a token's address is there to press, and a press copies it", async () => {
    await p.goto(base + "/os?token=" + JUP, { waitUntil: "domcontentloaded" }); await p.waitForTimeout(7000);
    const btn = p.locator("button[aria-label*='Copy the token' i]").first(); if (!(await btn.count())) return { ok: false, note: "no address to press on the token's board" };
    await btn.scrollIntoViewIfNeeded(); await btn.click(); await p.waitForTimeout(300); const clip = await p.evaluate(() => navigator.clipboard.readText()); return { ok: clip === JUP, note: "clipboard: " + clip.slice(0, 12) };
  });
  await p.evaluate(() => localStorage.clear()); await p.goto(base + "/os?market=SOL", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(7000);
  // (Enter in the size field is deliberately not on this list: the ticket has two main buttons, Buy and Sell, and no
  // exchange with two submits on Enter. A typed order must be a chosen side.)
  await check("desk", "TradingView", "a drag on the chart moves it through time", async () => {
    const host = p.locator(".wg.kind-chart .sdk-canvas-host").first(), cv = p.locator(".wg.kind-chart canvas").last(), cb = await cv.boundingBox();
    const shot = async () => { const s = await cv.screenshot({ clip: { x: cb.x, y: cb.y + cb.height - 26, width: cb.width - 70, height: 24 } }); return s.toString("base64"); };
    const a = await shot(); await p.mouse.move(cb.x + cb.width * 0.6, cb.y + cb.height * 0.4); await p.mouse.down(); await p.mouse.move(cb.x + cb.width * 0.3, cb.y + cb.height * 0.4, { steps: 8 }); await p.mouse.up(); await p.waitForTimeout(400); const z = await shot();
    await p.mouse.dblclick(cb.x + cb.width - 20, cb.y + cb.height * 0.5); return { ok: a !== z, note: a !== z ? "the time axis moved" : "the time axis did not move (bars " + (await host.getAttribute("data-bars")) + ")" };
  });
  await check("desk", "every dashboard", "a block is moved by dragging its title", async () => {
    const blk = p.locator(".wg.kind-whales").first(), head = blk.locator(".wg-head").first(); if (!(await head.count())) return { ok: null, note: "no Whales block" };
    await blk.scrollIntoViewIfNeeded(); const a = await blk.boundingBox(), h = await head.boundingBox();
    await p.mouse.move(h.x + 14, h.y + h.height / 2); await p.mouse.down(); await p.mouse.move(h.x - 200, h.y - 120, { steps: 12 }); await p.mouse.up(); await p.waitForTimeout(700); const z = await blk.boundingBox();
    return { ok: Math.abs(z.x - a.x) + Math.abs(z.y - a.y) > 20, note: `${Math.round(a.x)},${Math.round(a.y)} → ${Math.round(z.x)},${Math.round(z.y)}` };
  });
  console.log("desk errors", p.errs.slice(0, 3)); await ctx.close();
}
if (which !== "desk") {
  const { ctx, p } = await open("phone");
  const cdp = await ctx.newCDPSession(p);
  const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })) });
  const host = p.locator(".wg:not([hidden]) .sdk-canvas-host").first(), cv = p.locator(".wg:not([hidden]) canvas").last();
  await check("phone", "every map and chart app", "two fingers pinch the chart in and out", async () => {
    const cb = await cv.boundingBox(), y = cb.y + cb.height * 0.45, mid = cb.x + cb.width * 0.5;
    // one touch first, so the chart has said how many bars it shows
    await touch("touchStart", [[mid, y]]); await touch("touchMove", [[mid + 12, y]]); await touch("touchEnd", []); await p.waitForTimeout(300);
    const a = Number(await host.getAttribute("data-bars"));
    await touch("touchStart", [[mid - 30, y], [mid + 30, y]]); for (let i = 1; i <= 8; i++) await touch("touchMove", [[mid - 30 - i * 10, y], [mid + 30 + i * 10, y]]); await touch("touchEnd", []); await p.waitForTimeout(400);
    const z = Number(await host.getAttribute("data-bars")); return { ok: a > 0 && z > 0 && z < a * 0.8, note: "bars across " + a + " → " + z };
  });
  await check("phone", "Android, iOS", "a long press on the chart opens its menu", async () => {
    const cb = await cv.boundingBox(), x = cb.x + cb.width * 0.4, y = cb.y + cb.height * 0.4;
    await touch("touchStart", [[x, y]]); await p.waitForTimeout(1600); const n = await p.locator(".flyout").count(); await touch("touchEnd", []); await p.waitForTimeout(200);
    const items = await p.locator(".flyout [role=menuitem], .flyout button").allInnerTexts(); await p.mouse.click(8, 300).catch(() => undefined); await p.keyboard.press("Escape");
    return { ok: n > 0 || items.length > 0, note: items.map((t) => t.split("\n")[0]).slice(0, 3).join(" | ") || "nothing opened" };
  });
  await check("phone", "every app with one title", "the board's name opens the list of boards", async () => { await p.locator(".os-tab.on > button[role=tab]").tap(); await p.waitForTimeout(600); const n = await p.locator(".os-boardsheet .os-rows button").count(); await p.keyboard.press("Escape"); await p.waitForTimeout(400); return { ok: n > 1 && (await p.locator(".os-boardsheet").count()) === 0, note: n + " rows" }; });
  await check("phone", "every sheet", "a press outside the trade sheet closes it", async () => { await p.locator(".os-trade").tap(); await p.waitForTimeout(800); const was = await p.locator(".os-sheet.os-ticket").count(); await p.touchscreen.tap(180, 30); await p.waitForTimeout(700); const vis = await p.locator(".os-sheet.os-ticket").evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return cs.display !== "none" && cs.visibility !== "hidden" && r.height > 40 && r.top < innerHeight - 40; }).length); return { ok: was > 0 && vis === 0, note: was + " open, " + vis + " after" }; });
  await check("phone", "iOS, Android sheets", "the trade sheet is pulled down by its top to close", async () => {
    await p.locator(".os-trade").tap(); await p.waitForTimeout(900); const sh = p.locator(".os-sheet.os-ticket").first(); const r = await sh.boundingBox(); if (!r) return { ok: null, note: "no sheet" };
    const x = r.x + r.width / 2, y = r.y + 10; await touch("touchStart", [[x, y]]); for (let i = 1; i <= 10; i++) { await touch("touchMove", [[x, y + i * 30]]); await p.waitForTimeout(16); } await touch("touchEnd", []); await p.waitForTimeout(800);
    const vis = await p.locator(".os-sheet.os-ticket").evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return cs.display !== "none" && cs.visibility !== "hidden" && r.height > 40 && r.top < innerHeight - 40; }).length); if (vis) await p.keyboard.press("Escape"); return { ok: vis === 0, note: vis ? "still open" : "" };
  });
  console.log("phone errors", p.errs.slice(0, 3)); await ctx.close();
}
// A notice lies over nothing a hand is on. Two whale notices are made to appear (the feed is answered here with two
// fresh events) at the owner's laptop size, a desktop and a phone, and every control of a block, the bar, the board's
// row and the phone's dock under a notice's box is named. (Owner's screenshot, 19 Nov 2026: at the window's top right
// they covered the order ticket's venue, margin mode and leverage. The phone had the same fault with the order button.)
for (const [dev, opt] of [["laptop", { viewport: { width: 1210, height: 650 }, colorScheme: "dark" }], ["desk", { viewport: { width: 1440, height: 900 }, colorScheme: "dark" }], ["phone", { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" }]]) {
  if (which !== "both" && which !== dev && !(which === "desk" && dev === "laptop")) continue;
  const ctx = await b.newContext(opt);
  await ctx.route("**/api/points/alpha/me", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"gate":false}' }));
  await ctx.route("**/api/whales?only=events", (r) => { const now = Math.floor(Date.now() / 1000);
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ allEvents: [
      { id: "n1" + now, symbol: "SOL", kind: "open", side: "short", delta: 2100000, notional: 2100000, price: 73.61, time: now, trader: "Dywc" },
      { id: "n2" + now, symbol: "SOL", kind: "open", side: "long", delta: 1250000, notional: 1250000, price: 73.6, time: now, trader: "4Yi7" }] }) }); });
  const p = await ctx.newPage();
  await check(dev, "every notice", "a notice lies over no control of a block, the bar or the board's row", async () => {
    await p.goto(base + "/os?market=SOL", { waitUntil: "domcontentloaded" });
    await p.waitForSelector(".os-follow-alert", { timeout: 40000 }); await p.waitForTimeout(600);
    const over = await p.evaluate(() => {
      const out = [], notes = [...document.querySelectorAll(".os-follow-alert")];
      for (const n of notes) { const a = n.getBoundingClientRect();
        for (const c of document.querySelectorAll(".wg button, .wg input, .wg [role=tab], .os-bar button, .ws-bar button, .ws-bar a, nav.os-dock button, .os-trade")) { if (n.contains(c)) continue; const r = c.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
          if (r.left < a.right - 1 && r.right > a.left + 1 && r.top < a.bottom - 1 && r.bottom > a.top + 1) out.push((c.closest(".wg") ? [...c.closest(".wg").classList].find((x) => x.startsWith("kind-")) : c.closest(".ws-bar") ? "board row" : "bar") + " " + (c.innerText || c.getAttribute("aria-label") || "").trim().slice(0, 18)); } }
      return { n: notes.length, out };
    });
    return { ok: over.n > 0 && !over.out.length, note: over.n + " shown" + (over.out.length ? ", over: " + over.out.slice(0, 5).join(" · ") : "") };
  });
  await ctx.close();
}
await b.close();
fs.writeFileSync("/tmp/feel-conventions.json", JSON.stringify(out, null, 1));
console.log(`\n${out.filter((r) => r.ok === true).length} met · ${out.filter((r) => r.ok === false).length} missing · ${out.filter((r) => r.ok == null).length} not probed · /tmp/feel-conventions.json`);
process.exit(out.some((r) => r.ok === false) ? 1 : 0);
