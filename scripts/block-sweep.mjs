// Every block and every place, the way a visitor gets them, on a desktop (Chrome) and a phone (WebKit): what breaks
// and what reads wrong.
//   node scripts/block-sweep.mjs [origin] [desk|phone|both]      (default https://everytick.xyz, both)
// For each page it records:
//   err   — uncaught errors and console errors (a broken block, a failed render);
//   http  — our own requests answered 5xx, or 4xx other than the rate limit (429 is this script asking fast);
//   text  — words a trader should never read: NaN, undefined, null, Infinity, [object …], Invalid Date, -$0.00,
//           raw error names, hex codes; read from the page's visible text after it settled;
//   note  — blocks saying they could not load ("not answering", "could not load");
//   shape — text drawn smaller than the type scale's smallest step (--fs-micro, 10 px; SVG text measured as drawn,
//           after its viewBox scaling), and text flush against its block's edge instead of in the block's inset.
//           Added after the bubble map shipped with 9.4 px labels and edge-to-edge text on a 360 px phone, which
//           the overflow and overlap checks could not see: nothing overflowed, it was only off the scale.
// Blocks are opened the way links open them (/os?add=<kind>, with a token for the token blocks), each on a fresh
// device, so one block's failure cannot hide behind another's.
import { createRequire } from "node:module"; const require = createRequire(process.cwd() + "/");
const pw = require("playwright-core");
import fs from "node:fs";
const base = (process.argv[2] || "https://everytick.xyz").replace(/\/$/, ""), which = process.argv[3] || "both";
const model = fs.readFileSync("features/workspace/model.ts", "utf8");
const kinds = (/export type WidgetKind = ([^;]+);/.exec(model)[1].match(/"([a-z]+)"/g) || []).map((x) => x.slice(1, -1));
const tokenKinds = new Set([...model.matchAll(/^\s+([a-z]+): \{ title: "[^"]+"[^\n]*token: true/gm)].map((m) => m[1]));
const titles = Object.fromEntries([...model.matchAll(/^\s+([a-z]+): \{ title: "([^"]+)"/gm)].map((m) => [m[1], m[2]]));
const places = ["home", "spot", "stocks", "portfolio", "earn", "points"];
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const allPages = [["landing", "/"], ["alpha", "/alpha"], ["docs", "/docs"], ["os", "/os"], ...places.map((p) => ["place " + p, "/os?board=" + p]), ...kinds.map((k) => ["block " + k, "/os?add=" + k + (tokenKinds.has(k) ? "&token=" + JUP : "")])];
const NOTE = /not answering[^.]*\.|could not load[^.]*\.|Something went wrong[^.]*\.|failed to load[^.]*\./gi;
// ONLY=holders,liquidity sweeps just those pages (names contain the word)
const pages = process.env.ONLY ? allPages.filter(([n]) => process.env.ONLY.split(",").some((w) => n.includes(w))) : allPages;
const devices = { desk: { engine: "chromium", ctx: { viewport: { width: 1440, height: 900 } } }, phone: { engine: "webkit", ctx: { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true } } };
const out = [];
for (const dev of which === "both" ? ["desk", "phone"] : [which]) {
  const d = devices[dev];
  const b = d.engine === "chromium" ? await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] }) : await pw.webkit.launch();
  for (const [name, path] of pages) {
    const ctx = await b.newContext({ ...d.ctx, colorScheme: "dark" });
    const p = await ctx.newPage();
    const err = [], http = [];
    p.on("pageerror", (e) => err.push(String(e).slice(0, 160)));
    p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|status of 429/.test(m.text())) err.push("console: " + m.text().slice(0, 160)); });
    p.on("response", (r) => { const u = r.url(); if (!u.startsWith(base)) return; const s = r.status(); if (s >= 500 || (s >= 400 && s !== 429 && s !== 401)) http.push(s + " " + u.slice(base.length).split("?")[0].slice(0, 80)); });
    await p.goto(base + path, { waitUntil: "domcontentloaded", timeout: 45000 }).catch((e) => err.push("open: " + e.message.slice(0, 80)));
    await p.waitForTimeout(9000);
    if (dev === "phone" && name.startsWith("block ")) {
      // a phone shows one block at a time: the one just added is the last tab of the dock
      // the tab named like the block (a token board may already hold it), else the newest tab
      const tabs = p.locator(".os-dock button, nav.os-dock button"); const names = await tabs.allInnerTexts().catch(() => []);
      const want = (titles[name.slice(6)] || "").toLowerCase(), at = names.findIndex((t) => want && t.toLowerCase().includes(want));
      if (names.length) { await tabs.nth(at >= 0 ? at : names.length - 1).click({ force: true }).catch(() => undefined); await p.waitForTimeout(2500); }
    }
    // what opens on request inside a block is swept open too (the bubble map)
    const opener = p.locator(".bm-wrap > button[aria-expanded=false]").first();
    if (await opener.count().catch(() => 0)) { await opener.click({ force: true }).catch(() => undefined); await p.waitForTimeout(12000); }
    const text = await p.evaluate(() => document.body.innerText).catch(() => "");
    const odd = [...new Set(text.split("\n").map((l) => l.trim()).filter((l) => l.length < 300 && /\bNaN\b|\bundefined\b|\bnull\b|\bInfinity\b|\[object [A-Za-z]+\]|Invalid Date|-\$0\.00|\$-\d|\b[A-Z][a-zA-Z]+Error\b|\bError:|0x[0-9a-fA-F]{6,}|\{"/.test(l)))].slice(0, 4);
    const notes = [...new Set(text.match(NOTE) || [])].slice(0, 3);
    const shape = await p.evaluate(() => {
      const out = [];
      for (const block of document.querySelectorAll(".wg:not([hidden])")) {
        const box = block.getBoundingClientRect(); if (!box.width || !box.height) continue;
        const kind = [...block.classList].find((c) => c.startsWith("kind-"))?.slice(5) || "?";
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const t = n.textContent.trim(); if (!t) continue;
          const el = n.parentElement; if (!el || el.closest("[aria-hidden=true], .tk-icon, input, textarea")) continue;
          const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.display === "none" || +cs.opacity === 0) continue;
          const r = document.createRange(); r.selectNodeContents(n); const rect = r.getBoundingClientRect();
          if (!rect.width || rect.bottom < box.top || rect.top > box.bottom || rect.right < 0 || rect.left > innerWidth) continue;
          // scrolled out of a strip that scrolls sideways: not where a reader sees it
          let clip = el.parentElement, hidden = false;
          while (clip && clip !== block) { const cr = clip.getBoundingClientRect(); const o = getComputedStyle(clip).overflowX; if (o !== "visible" && (rect.right <= cr.left + 1 || rect.left >= cr.right - 1)) { hidden = true; break; } clip = clip.parentElement; }
          if (hidden) continue;
          const scale = el instanceof SVGElement ? (el.ownerSVGElement || el).getScreenCTM?.()?.a || 1 : 1;
          const px = parseFloat(cs.fontSize) * scale;
          if (px < 9.95) out.push(kind + ": " + px.toFixed(1) + "px \"" + t.slice(0, 24) + "\"");
          if (rect.left - box.left < 6 && !el.closest("table, .wg-head, button")) out.push(kind + ": flush left \"" + t.slice(0, 24) + "\"");
        }
        // boxes (buttons, fields, drawings) that start at the block's edge while not spanning it: out of the inset
        for (const el of block.querySelectorAll("button, input, select, svg, img, canvas")) {
          if (el.closest(".wg-head, table, [aria-hidden=true]") || el.parentElement?.closest("svg")) continue;
          const r = el.getBoundingClientRect(); if (!r.width || r.bottom < box.top || r.top > box.bottom) continue;
          // a strip that scrolls sideways runs past the edge on purpose: what is cut there says "there is more"
          let strip = el.parentElement, scrolls = false;
          while (strip && strip !== block) { if (strip.scrollWidth > strip.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(strip).overflowX)) { scrolls = true; break; } strip = strip.parentElement; }
          if (scrolls) continue;
          if (r.left - box.left < 2 && r.width < box.width - 8) out.push(kind + ": " + el.tagName.toLowerCase() + " flush left " + (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 24));
          if (box.right - r.right < 2 && r.width < box.width - 8 && r.left > box.left + 8) out.push(kind + ": " + el.tagName.toLowerCase() + " flush right " + (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 24));
        }
      }
      // anything past the window's right edge (the wallet's address ran off a 1210 px window with ten boards open)
      if (document.documentElement.scrollWidth > innerWidth + 1) out.unshift("page: " + document.documentElement.scrollWidth + "px wide in a " + innerWidth + "px window");
      return [...new Set(out)].slice(0, 8);
    }).catch(() => []);
    // the block asked for is really on screen (a sweep of pages that never showed it would prove nothing)
    // the trade board a first visit opens already holds a chart, a book and a ticket (a phone shows them as its own tabs)
    if (name.startsWith("block ")) { const k = name.slice(6); if (!(dev === "phone" && ["chart", "order", "book"].includes(k)) && titles[k] && !text.toLowerCase().includes(titles[k].toLowerCase())) err.push("not shown: no \"" + titles[k] + "\" on the page"); }
    out.push({ dev, name, err: [...new Set(err)].slice(0, 4), http: [...new Set(http)].slice(0, 5), odd, notes, shape });
    const flag = err.length || http.length || odd.length || notes.length || shape.length;
    console.log(`${dev.padEnd(5)} ${name.padEnd(18)} ${flag ? "" : "ok"}${err.length ? "\n   err  " + JSON.stringify([...new Set(err)].slice(0, 3)) : ""}${http.length ? "\n   http " + JSON.stringify([...new Set(http)].slice(0, 5)) : ""}${odd.length ? "\n   text " + JSON.stringify(odd) : ""}${notes.length ? "\n   note " + JSON.stringify(notes) : ""}${shape.length ? "\n   shape " + JSON.stringify(shape) : ""}`);
    await ctx.close();
  }
  await b.close();
}
fs.writeFileSync("/tmp/block-sweep.json", JSON.stringify(out, null, 1));
const bad = out.filter((r) => r.err.length || r.http.length || r.odd.length || r.shape.length);
console.log(`\n${out.length} pages · ${bad.length} with errors, failed requests or odd text · ${out.filter((r) => r.notes.length).length} with a block that could not load`);
