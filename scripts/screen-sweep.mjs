// Every screen at phone, laptop and desktop size, in the engine an iPhone draws with: rows on top of each other, content spilling out of
// its box, text under its neighbour, rows cut in height. Chrome's phone emulation shows none of what Safari gets wrong.
//   ENGINE=webkit node scripts/screen-sweep.mjs https://everytick.xyz mob        (npx playwright-core install webkit once)
//   PAGES='[["tokens","/tokens"]]' SHOTS=/tmp/shots ENGINE=webkit node scripts/screen-sweep.mjs http://127.0.0.1:3100 mob
import { createRequire } from "node:module"; const require = createRequire(import.meta.url); const pw = require("playwright-core"); const engine = process.env.ENGINE === "webkit" ? pw.webkit : pw.chromium;
const base = process.argv[2]; const only = process.argv[3] || ""; const tag = (base.includes("127") ? "local" : "live") + (process.env.ENGINE === "webkit" ? "-wk" : ""); const fs = await import("node:fs");
const b = process.env.ENGINE === "webkit" ? await engine.launch() : await engine.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const find = () => {
  const out = []; const seen = new Set();
  const name = (el) => el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
  const flow = (el) => { const cs = getComputedStyle(el); return cs.position !== "absolute" && cs.position !== "fixed" && cs.position !== "sticky" && cs.display !== "none" && cs.visibility !== "hidden" && cs.display !== "contents"; };
  for (const parent of document.querySelectorAll("body *")) {
    if (!parent.offsetParent && getComputedStyle(parent).position !== "fixed") continue;
    if (parent.closest("svg, canvas, .chart-host, .tv-lightweight-charts")) continue;
    const kids = [...parent.children].filter((k) => flow(k) && k.getBoundingClientRect().width > 0 && k.getBoundingClientRect().height > 0);
    for (let i = 0; i + 1 < kids.length; i++) {
      if (kids[i].getClientRects().length > 1 || kids[i + 1].getClientRects().length > 1) continue;   // running text broken over lines: its outer box is not its shape
      const a = kids[i].getBoundingClientRect(), c = kids[i + 1].getBoundingClientRect();
      const x = Math.min(a.right, c.right) - Math.max(a.left, c.left), y = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
      if (x > 3 && y > 3) { const k = name(parent) + " > " + name(kids[i]) + " ∩ " + name(kids[i + 1]); if (!seen.has(k)) { seen.add(k); out.push("OVERLAP " + Math.round(x) + "×" + Math.round(y) + "  " + k + "  '" + (kids[i].textContent || "").trim().slice(0, 16) + "' / '" + (kids[i + 1].textContent || "").trim().slice(0, 16) + "'"); } }
    }
    // text wider than its own box, in a box that neither clips nor scrolls: it runs under its neighbour
    if ([...parent.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) {
      const cs0 = getComputedStyle(parent);
      if (cs0.display !== "inline" && cs0.overflowX === "visible" && parent.scrollWidth > parent.clientWidth + 2 && parent.clientWidth > 0) { const k = "SPILL-X " + name(parent) + " < " + name(parent.parentElement); if (!seen.has(k)) { seen.add(k); out.push(k + " by " + (parent.scrollWidth - parent.clientWidth) + "px  '" + parent.textContent.trim().slice(0, 20) + "'"); } }
      if (cs0.overflowY === "hidden" && parent.scrollHeight > parent.clientHeight + 3 && parent.clientHeight > 0 && parent.clientHeight < 40 && cs0.webkitLineClamp === "none") { const k = "CUT-Y " + name(parent); if (!seen.has(k)) { seen.add(k); out.push(k + " " + parent.clientHeight + " of " + parent.scrollHeight + "px  '" + parent.textContent.trim().slice(0, 20) + "'"); } }
    }
    // content taller or wider than a box that does not scroll or clip: it lies over whatever comes next
    const cs = getComputedStyle(parent);
    if (parent.children.length && cs.overflowY === "visible" && parent.scrollHeight > parent.clientHeight + 3 && parent.clientHeight > 0 && cs.display !== "inline" && !parent.querySelector("canvas, .chart-host")) {
      const k = "SPILL-Y " + name(parent); if (!seen.has(k)) { seen.add(k); out.push(k + " by " + (parent.scrollHeight - parent.clientHeight) + "px  '" + parent.textContent.trim().slice(0, 20) + "'"); }
    }
  }
  // words that are a program's, not a person's: a value that was never there, printed
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const t = walker.currentNode; const el = t.parentElement;
    if (!el || !el.offsetParent || el.closest("script, style, code, pre")) continue;
    const m = /\b(undefined|NaN|\[object Object\]|Infinity)\b|(^|[\s(])null($|[\s)])|\$-|\b1 (holders|trades|buys|sells|launches|markets|tokens|orders|positions|days|hours|minutes)\b/.exec(t.textContent);
    if (m) { const k = "TEXT '" + m[0].trim() + "' in " + name(el); if (!seen.has(k)) { seen.add(k); out.push(k + "  '" + t.textContent.trim().slice(0, 40) + "'"); } }
  }
  // a list squeezed to nothing: a box that scrolls, holding many times more than it shows, in a few pixels of height
  for (const el of document.querySelectorAll("body *")) { const cs = getComputedStyle(el); if (cs.overflowY !== "auto" && cs.overflowY !== "scroll") continue; if (el.children.length > 3 && el.clientHeight < 140 && el.scrollHeight > el.clientHeight * 4 && el.getBoundingClientRect().width > 200) { const k = "SQUEEZED " + name(el); if (!seen.has(k)) { seen.add(k); out.push(k + "  shows " + el.clientHeight + " of " + el.scrollHeight + "px  '" + el.textContent.trim().slice(0, 20) + "'"); } } }
  // slanted text: nothing in this design is set in italics, so a slant is an <em> nobody styled
  for (const el of document.querySelectorAll("body *")) { if (!el.offsetParent || el.closest("svg, canvas") || getComputedStyle(el).fontStyle === "normal" || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue; const k = "ITALIC " + name(el) + " in " + name(el.parentElement); if (!seen.has(k)) { seen.add(k); out.push(k + "  '" + el.textContent.trim().slice(0, 20) + "'"); } }
  // something laid on top of text by position (a tag over a name)
  const texts = [];
  for (const el of document.querySelectorAll("body *")) { if (el.offsetParent && !el.closest("svg, canvas") && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight) texts.push([el, r]); } }
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (el.matches("i.bar, .depth, .curve")) continue;   // drawn behind the figures on purpose
    if (cs.position !== "absolute" || cs.pointerEvents === "none" || cs.visibility === "hidden" || cs.opacity === "0" || el.closest("svg, canvas, .modal-back, .chart-host")) continue;
    const r = el.getBoundingClientRect(); if (r.width < 4 || r.height < 4 || r.width > 260 || r.height > 60 || r.bottom < 0 || r.top > innerHeight) continue;
    if (!(el.textContent || "").trim() && cs.backgroundColor === "rgba(0, 0, 0, 0)") continue;
    for (const [t, tr] of texts) {
      if (t === el || el.contains(t) || t.contains(el)) continue;
      const x = Math.min(r.right, tr.right) - Math.max(r.left, tr.left), y = Math.min(r.bottom, tr.bottom) - Math.max(r.top, tr.top);
      if (x > 6 && y > 6 && el.parentElement && el.parentElement.contains(t)) { const k = "OVER " + name(el) + " on " + name(t); if (!seen.has(k)) { seen.add(k); out.push(k + " " + Math.round(x) + "×" + Math.round(y) + "  '" + (el.textContent || "").trim().slice(0, 14) + "' on '" + t.textContent.trim().slice(0, 18) + "'"); } break; }
    }
  }
  // a word cut in the middle by a box that hides what does not fit, with no "…" to say so ("Earnings Nov 1")
  for (const [el, r] of texts) {
    if (el.closest(".bubbles")) continue;   // a mark at the edge of a chart is cut by the chart, as a candle is
    const cs = getComputedStyle(el); if (cs.whiteSpace !== "nowrap" || cs.textOverflow === "ellipsis" || r.width < 8) continue;
    let l = r.left, rt = r.right, by = null;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const as = getComputedStyle(a); if (as.overflowX === "auto" || as.overflowX === "scroll") { by = null; break; }   // scrolled out of view is not cut
      if (as.overflowX !== "hidden" && as.overflowX !== "clip") continue;
      const q = a.getBoundingClientRect(); if (q.left > l + 2 || q.right < rt - 2) { by = by || a; l = Math.max(l, q.left); rt = Math.min(rt, q.right); }
    }
    if (by && rt - l > 4 && rt - l < r.width - 2) { const k = "CUT-X " + name(el) + " by " + name(by); if (!seen.has(k)) { seen.add(k); out.push(k + "  " + Math.round(rt - l) + " of " + Math.round(r.width) + "px  '" + el.textContent.trim().slice(0, 20) + "'"); } }
  }
  return { out: out.slice(0, 16), pageOverflow: document.documentElement.scrollWidth > innerWidth + 1 };
};
for (const [dev, w, h] of [["mob", 390, 844], ["desk", 1440, 900], ["lap", 1100, 760], ["tab", 820, 1180]]) {
  if (only && only !== dev) continue;
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: w < 500, hasTouch: w < 500, colorScheme: "dark" });
  const report = async (p, label) => { const r = await p.evaluate(find); console.log(`[${dev}] ${label}: ${r.out.length ? "" : "clean"}${r.pageOverflow ? "  PAGE OVERFLOWS SIDEWAYS" : ""}`); for (const l of r.out) console.log("     " + l.slice(0, 210)); if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${tag}-${dev}-${label}.png` }); };
  for (const [label, path] of (process.env.PAGES ? JSON.parse(process.env.PAGES) : [["home", "/home"], ["trade", "/trade"], ["trade-nvda", "/trade?market=NVDA"], ["spot", "/trade?spot=" + JUP], ["tokens", "/tokens"], ["stocks", "/stocks"], ["token", "/t/" + JUP], ["portfolio", "/portfolio"], ["markets", "/markets"], ["points", "/points"], ["landing", "/"]])) {
    const p = await ctx.newPage(); const trouble = new Set();
    p.on("pageerror", (e) => trouble.add("ERROR " + String(e).slice(0, 150)));
    p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|favicon|net::ERR/.test(m.text())) trouble.add("CONSOLE " + m.text().slice(0, 150)); });
    p.on("response", (r) => { const u = r.url(); if (r.status() >= 400 && u.startsWith(base) && !/\/api\/(wallet|points|agent)|_next\/image/.test(u)) trouble.add("HTTP " + r.status() + " " + u.replace(base, "").slice(0, 90)); });
    await p.goto(base + path, { waitUntil: "domcontentloaded" }).catch(() => {}); await p.waitForTimeout(6000); await report(p, label);
    p.once("close", () => { for (const t of trouble) console.log("     " + t); });
    if (label === "trade") { // the new-tab page, as the owner opened it
      await p.locator("button[aria-label*='New tab'], .tabstrip .tab-new, button[title*='New tab']").first().click({ timeout: 4000 }).catch((e) => console.log("   (no new-tab button: " + String(e).slice(0, 60) + ")"));
      await p.waitForTimeout(2500); await report(p, "newtab");
      await p.evaluate(() => { const l = document.querySelector(".nt-list, .newtab, .nt"); if (l) l.scrollTop = 300; }); await p.waitForTimeout(400); await report(p, "newtab-scrolled");
    }
    if (label === "home") { await p.locator("button[aria-label=\"Search\"]:visible, .search-btn:visible").first().click({ timeout: 3000 }).catch(() => {}); await p.waitForTimeout(1800); if (await p.locator(".gs").count()) { await report(p, "search"); await p.keyboard.type("sol").catch(() => {}); await p.waitForTimeout(2500); await report(p, "search-sol"); } else console.log("   (search did not open)"); }
    if (label === "trade") {
      // the tools open from the menu (in place, since the terminal is on screen); workspaces from the new-tab box
      await p.keyboard.press("Escape").catch(() => {}); await p.waitForTimeout(300);   // the new-tab box from the step before
      for (const [vname, text] of [["venues", "Compare venues"], ["board", "Options board"], ["releases", "Releases"], ["maker", "Maker"]]) {
        await p.locator(".nav-more:visible, button[aria-label='More']:visible").first().click({ timeout: 4000 }).catch(() => {}); await p.locator(".nav-list").waitFor({ timeout: 4000 }).catch(() => {});
        const item = p.locator(".nav-list a", { hasText: text }).first(); if (!(await item.count())) { console.log("   (tool not found: " + vname + ")"); await p.keyboard.press("Escape").catch(() => {}); continue; }
        await item.click({ timeout: 4000 }).catch(() => {}); await p.waitForTimeout(4500); await report(p, "view-" + vname);
      }
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("et-open-view", { detail: "earn" }))); await p.waitForTimeout(4500); await report(p, "view-earn");
      for (const [vname, text] of [["desk", "Stocks Desk"], ["blank", "Blank workspace"]]) {
        await p.locator("button[aria-label*='New tab'], .tabstrip .tab-new, button[title*='New tab']").first().click({ timeout: 4000 }).catch(() => {}); await p.waitForTimeout(700);
        const btn = p.locator("button", { hasText: text }).first(); if (!(await btn.count())) { console.log("   (view not found: " + vname + ")"); continue; }
        await btn.click({ timeout: 4000 }).catch(() => {}); await p.waitForTimeout(4500); await report(p, "view-" + vname);
      }
    }
    if (label === "stocks") { await p.evaluate(() => { const c = [...document.querySelectorAll("*")].find((e) => /Pre-IPO/.test(e.textContent || "") && e.children.length === 0); c?.scrollIntoView({ block: "center" }); }); await p.waitForTimeout(900); await report(p, "stocks-preipo"); }
    await p.close();
  }
  await ctx.close();
}
await b.close();
