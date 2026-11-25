// What a hand cannot reach. Every block and every place, at the size a visitor gets, at the block's smallest size,
// and on a phone, looked at for whole kinds of fault rather than for one bug:
//
//   above / before   a scrolling list whose content starts before the place its scrolling starts, so that part can
//                    never be scrolled to. (The order book's asks, 18 Nov 2026: pushed to the bottom with
//                    justify-content: flex-end, they ran off the top and only the bids scrolled.)
//   cut              content taller or wider than its box, in a box that clips and does not scroll, and is not a
//                    one-line ellipsis: something is there and cannot be seen.
//   control          a button, link or field less than three quarters visible, with nothing that scrolls to it.
//   figure           a price, an amount or a percentage shortened with an ellipsis.
//   small            (phone) a control under 24 px on a side with no enlarged hit area (WCAG 2.5.8).
//   page             the page itself wider than the window.
//   fold             (desk, laptop) a board drawn as one screen (26 rows or fewer) with a block ending under the
//                    window: the trader scrolls a trading screen to see its positions. (19 Nov 2026: every board
//                    was about 990 px tall whatever the window; the owner's laptop shows 650.)
//   norow            a block whose table has rows to show and not one of them whole inside it: a list of column
//                    names. (Tables only: a feed of stories or posts under a lead is a page that is scrolled.)
//   submit           the order ticket's Buy or Sell not in the window.
//   ragged           a list whose rows each carry two or more figures that do not line up from row to row: every
//                    row is a sentence to be read, where a column would be compared at a glance. (The positions,
//                    19 Nov 2026: "2,600 at 110.71 · liq 126.04 · +$95.8K" a row; no script looked at whether a
//                    list could be read, only whether it was cut.)
//   dim              text a trader reads at less than 4.5:1 against what is behind it (WCAG 1.4.3). (19 Nov 2026: 72
//                    of a trading board's 272 pieces of text were 3.0 to 4.0:1, the book's sizes and every column's
//                    name among them; no script had measured a colour.) A disabled control and a field's
//                    placeholder are not text that is read; text over a picture or the chart is not measured.
//   tiny             text under 11 px.
// "laptop" is the owner's own screen (a 13-inch laptop's browser, about 1210 x 650 of page): everything had been
// looked at only at 1440 x 900 and 360 x 780, so nothing here could say his screen was cut.
//
//   node scripts/feel-reach.mjs [origin] [desk|laptop|min|phone|layers|all]     (default http://127.0.0.1:3100, all)
//   ONLY=book,chart   only the pages whose name holds one of the words
// "min" opens each block alone on a board at its smallest allowed size (features/workspace/model.ts, minW × minH).
// Results: /tmp/feel-reach.json, and a count by kind of fault at the end. The same fault found on many pages is
// one line with the pages named.
import { createRequire } from "node:module"; const require = createRequire(process.cwd() + "/");
const pw = require("playwright-core");
import fs from "node:fs";
import { connect, viewAs } from "./feel-wallet.mjs";
const base = (process.argv[2] || "http://127.0.0.1:3100").replace(/\/$/, ""), which = process.argv[3] || "all";
const model = fs.readFileSync("features/workspace/model.ts", "utf8");
const kinds = (/export type WidgetKind = ([^;]+);/.exec(model)[1].match(/"([a-z]+)"/g) || []).map((x) => x.slice(1, -1));
const spec = Object.fromEntries([...model.matchAll(/^\s+([a-z]+): \{ title: "([^"]+)"[^\n]*?\bw: (\d+), h: (\d+)(?:, minW: (\d+))?(?:, minH: (\d+))?([^\n]*)/gm)].map((m) => [m[1], { title: m[2], w: +m[3], h: +m[4], minW: +(m[5] || 4), minH: +(m[6] || 6), token: /token: true/.test(m[7]) }]));
const places = ["home", "spot", "stocks", "portfolio", "earn", "points", "news", "agent"];
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const blocks = kinds.filter((k) => spec[k]).map((k) => ["block " + k, "/os?add=" + k + (spec[k].token ? "&token=" + JUP : ""), k]);
const pagesFull = [["landing", "/"], ["os", "/os"], ...places.map((p) => ["place " + p, "/os?board=" + p]), ...blocks];
const only = (list) => (process.env.ONLY ? list.filter(([n]) => process.env.ONLY.split(",").some((w) => n.includes(w))) : list);

// runs in the page: the faults of what is on screen now
const look = (phone) => {
  const out = [];
  const shown = (el) => { const cs = getComputedStyle(el); if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity === 0) return false; const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
  const name = (el) => { const parts = []; for (let n = el, k = 0; n && n !== document.body && k < 3; n = n.parentElement, k++) parts.push(n.tagName.toLowerCase() + (typeof n.className === "string" && n.className.trim() ? "." + n.className.trim().split(/\s+/).slice(0, 2).join(".") : "")); return parts.join(" < "); };
  const kindOf = (el) => { const b = el.closest(".wg"); return b ? [...b.classList].find((c) => c.startsWith("kind-"))?.slice(5) || "?" : el.closest(".os-bar") ? "bar" : el.closest(".os-sheet, .os-menu") ? "sheet" : "page"; };
  const scrolls = (el, axis) => { const cs = getComputedStyle(el); return /auto|scroll/.test(axis === "y" ? cs.overflowY : cs.overflowX) && (axis === "y" ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1); };
  const add = (rule, el, note) => out.push({ rule, kind: kindOf(el), at: name(el), note });
  const all = [...document.querySelectorAll("body *")].filter((el) => !(el instanceof SVGElement) && el.tagName !== "CANVAS" && !el.closest("[hidden], [aria-hidden=true], .sdk-canvas-host, svg") && shown(el));
  for (const el of all) {
    const cs = getComputedStyle(el), box = el.getBoundingClientRect();
    const top = box.top + el.clientTop, left = box.left + el.clientLeft;
    // a scroller whose content starts before its start
    if (/auto|scroll/.test(cs.overflowY) && el.scrollTop === 0 && !/reverse/.test(cs.flexDirection)) {
      const lost = [...el.children].filter((c) => shown(c) && getComputedStyle(c).position !== "absolute" && getComputedStyle(c).position !== "fixed" && getComputedStyle(c).position !== "sticky").map((c) => top - c.getBoundingClientRect().top).filter((d) => d > 4);
      if (lost.length) add("above", el, Math.round(Math.max(...lost)) + "px of content sits above where its scrolling starts");
    }
    if (/auto|scroll/.test(cs.overflowX) && el.scrollLeft === 0 && cs.direction !== "rtl" && cs.flexDirection !== "row-reverse") {
      const lost = [...el.children].filter((c) => shown(c) && !/absolute|fixed|sticky/.test(getComputedStyle(c).position)).map((c) => left - c.getBoundingClientRect().left).filter((d) => d > 4);
      if (lost.length) add("before", el, Math.round(Math.max(...lost)) + "px of content sits left of where its scrolling starts");
    }
    // content cut by a box that does not scroll
    const clipY = /hidden|clip/.test(cs.overflowY), clipX = /hidden|clip/.test(cs.overflowX);
    // meant to run past its box: a clamp of lines; a row that wraps and shows its first line only (what does not
    // fit is dropped on purpose, e.g. a market's badges); a strip that is moved by an animation (a ticker)
    const clamp = (cs.webkitLineClamp && cs.webkitLineClamp !== "none") || cs.flexWrap === "wrap";
    const moved = [el, ...el.children].some((c) => getComputedStyle(c).animationName !== "none");
    if (clipY && !clamp && el.scrollHeight - el.clientHeight > 6 && el.clientHeight > 8) {
      // what is cut must be something to read or press, not a decoration laid over the edge
      const cut = [...el.querySelectorAll("*")].find((c) => shown(c) && !/absolute|fixed/.test(getComputedStyle(c).position) && (c.childElementCount === 0 ? (c.textContent || "").trim() : c.matches("button, a, input")) && c.getBoundingClientRect().top >= box.bottom - 1);
      if (cut && ![...el.querySelectorAll("*")].some((c) => c.contains(cut) && scrolls(c, "y"))) add("cut", el, (el.scrollHeight - el.clientHeight) + "px below is hidden: \"" + (cut.textContent || cut.getAttribute("aria-label") || "").trim().slice(0, 30) + "\"");
    }
    if (clipX && !moved && cs.textOverflow !== "ellipsis" && el.scrollWidth - el.clientWidth > 6 && el.clientWidth > 8) {
      const cut = [...el.querySelectorAll("*")].find((c) => shown(c) && !/absolute|fixed/.test(getComputedStyle(c).position) && getComputedStyle(c).textOverflow !== "ellipsis" && (c.childElementCount === 0 ? (c.textContent || "").trim() : c.matches("button, a, input")) && c.getBoundingClientRect().right > box.right + 4 && c.getBoundingClientRect().left < box.right);
      if (cut && !cut.closest("[style*='transform']") && ![...el.querySelectorAll("*")].some((c) => c.contains(cut) && (scrolls(c, "x") || getComputedStyle(c).textOverflow === "ellipsis"))) add("cut", el, "cut on the right: \"" + (cut.textContent || cut.getAttribute("aria-label") || "").trim().slice(0, 30) + "\"");
    }
  }
  // a figure or a ticker shortened to "…": an ellipsis is fair on a name or a sentence, never on a price, an amount or
  // a market's symbol, which are what the row is for (History on a phone read "kPEP Buy 3,686,000 at … fee $…")
  for (const el of all) {
    const cs = getComputedStyle(el); if (cs.textOverflow !== "ellipsis" || !/hidden|clip/.test(cs.overflowX) || el.scrollWidth - el.clientWidth < 3 || el.clientWidth < 8) continue;
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim() || (el.childElementCount <= 2 ? (el.textContent || "").trim() : "");
    const mono = /mono/i.test(cs.fontFamily) || !!el.closest(".mono");
    if (text && text.length < 40 && (/^[+−-]?\$?[\d][\d,.]*[KMB%×x]?$/.test(text) || (mono && /\d/.test(text) && /\$|\bat\b|%/.test(text)))) add("figure", el, "a figure is shortened with an ellipsis: \"" + text.slice(0, 30) + "\"");
  }
  // a control mostly hidden with nothing that scrolls to it
  for (const el of all.filter((e) => e.matches("button, a[href], input, select, textarea, [role=button], [role=tab], [role=menuitem]"))) {
    const r = el.getBoundingClientRect(); let v = { l: r.left, t: r.top, r: r.right, b: r.bottom }, reach = false;
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a); if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      // a name shortened with an ellipsis is cut on purpose, and what is left of it still takes the press
      if (cs.textOverflow === "ellipsis" && r.left >= a.getBoundingClientRect().left - 1) { reach = true; break; }
      const b = a.getBoundingClientRect();
      if ((v.t < b.top - 1 || v.b > b.bottom + 1) && /auto|scroll/.test(cs.overflowY)) reach = true;
      if ((v.l < b.left - 1 || v.r > b.right + 1) && /auto|scroll/.test(cs.overflowX)) reach = true;
      v = { l: Math.max(v.l, b.left), t: Math.max(v.t, b.top), r: Math.min(v.r, b.right), b: Math.min(v.b, b.bottom) };
    }
    v = { l: Math.max(v.l, 0), t: Math.max(v.t, 0), r: Math.min(v.r, innerWidth), b: Math.min(v.b, innerHeight) };
    const seen = Math.max(0, v.r - v.l) * Math.max(0, v.b - v.t) / (r.width * r.height);
    if (seen < 0.75 && !reach && !(document.documentElement.scrollHeight > innerHeight + 4 && r.bottom > innerHeight)) add("control", el, Math.round(seen * 100) + "% visible: \"" + (el.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "").trim().slice(0, 28) + "\"");
    if (phone && Math.min(r.width, r.height) < 23.5 && seen > 0.9) {
      const a = getComputedStyle(el, "::after"), grown = a.content !== "none" && a.position === "absolute" && (parseFloat(a.top) < 0 || parseFloat(a.left) < 0);
      const b = getComputedStyle(el, "::before"), grownB = b.content !== "none" && b.position === "absolute" && (parseFloat(b.top) < 0 || parseFloat(b.left) < 0);
      if (!grown && !grownB && !el.matches("input[type=checkbox], input[type=radio], input[type=range]")) add("small", el, Math.round(r.width) + "×" + Math.round(r.height) + " \"" + (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 24) + "\"");
    }
  }
  if (!phone) {
    const board = document.querySelector(".ws[data-rows]"), rows = +(board?.getAttribute("data-rows") || 0);
    const blocksOn = [...document.querySelectorAll(".ws-grid .wg")].filter(shown);
    if (rows > 0 && rows <= 26) for (const el of blocksOn) { const r = el.getBoundingClientRect(); if (r.bottom > innerHeight + 1) add("fold", el, "ends " + Math.round(r.bottom - innerHeight) + "px under a " + innerHeight + "px window"); }
    for (const el of blocksOn) {
      const box = el.getBoundingClientRect(), list = [...el.querySelectorAll(".wg-body [role=row]:not(.abt-head), .wg-body tbody tr")].filter(shown);
      if (list.length >= 2 && !list.some((x) => { const r = x.getBoundingClientRect(); return r.top >= box.top - 1 && r.bottom <= box.bottom + 1; })) add("norow", el, list.length + " rows, none whole in view (block " + Math.round(box.height) + "px tall)");
    }
    for (const el of [...document.querySelectorAll(".ws-grid .wg.kind-order .ticket-submit button, .ws-grid .wg .swap > .swap-go")].filter(shown)) { const r = el.getBoundingClientRect(); if (r.bottom > innerHeight + 1 || r.top < 0) add("submit", el, "its foot is at " + Math.round(r.bottom) + " in a " + innerHeight + "px window"); }
  }
  {
    // rows of one list: the same parent, the same tag and class, three or more on screen
    const fig = /^[+\-−$<>~≈]{0,2}\$?\d[\d,.]*\s?(%|[KMB]|×|bps|SOL|USDC)?$/;
    const lists = new Map();
    for (const el of all) { if (!el.closest(".wg-body, .os-sheet")) continue; const par = el.parentElement; if (!par) continue; const k = el.tagName + "." + (typeof el.className === "string" ? el.className.replace(/\b(on|up|down|long|short|open|held)\b/g, "").trim() : ""); if (!lists.has(par)) lists.set(par, new Map()); const m = lists.get(par); if (!m.has(k)) m.set(k, []); m.get(k).push(el); }
    for (const [par, m] of lists) for (const [, rows] of m) {
      if (rows.length < 3 || par.tagName === "DL") continue; // a list of named facts (a dl) is not a table: each is its own quantity
      const r0 = rows[0].getBoundingClientRect(); if (r0.width < 160 || r0.height > 120) continue;
      if (!rows.every((x) => Math.abs(x.getBoundingClientRect().left - r0.left) < 2)) continue; // a stack of rows, not a line of cells
      const figs = rows.slice(0, 8).map((row) => { const out = []; const tw = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); for (let n = tw.nextNode(); n; n = tw.nextNode()) { const t = n.textContent.trim(); if (!t || !fig.test(t) || !n.parentElement || !shown(n.parentElement)) continue;
          // a figure on a button or in a chip (a leverage tag beside a name) is a label, not a column of the table
          { const pe = n.parentElement, cs = getComputedStyle(pe); if (pe.closest("button") || (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") || parseFloat(cs.borderTopWidth) > 0) continue; } const rg = document.createRange(); rg.selectNodeContents(n); const b = rg.getBoundingClientRect(); if (b.width > 1) out.push([Math.round(b.left), Math.round(b.right)]); } return out; });
      // rows are compared with rows that carry as many figures (a row with a dash where a figure would be is left
      // out: its second figure is another row's third)
      const counts = new Map(); for (const f of figs) counts.set(f.length, (counts.get(f.length) || 0) + 1);
      const n = [...counts].sort((x, y) => y[1] - x[1])[0][0]; const same_n = figs.filter((f) => f.length === n);
      if (n < 2 || same_n.length < 3) continue;
      figs.length = 0; figs.push(...same_n);
      // a figure is in a column when most other rows have a figure that starts or ends where it does
      let off = 0; for (const [l, r] of figs[0]) { const inCol = figs.slice(1).filter((f) => f.some(([l2, r2]) => Math.abs(l2 - l) <= 2 || Math.abs(r2 - r) <= 2)).length; if (inCol < (figs.length - 1) * 0.6) off++; }
      if (off >= 2 || (off >= 1 && n <= 2)) add("ragged", rows[0], off + " of " + n + " figures in " + rows.length + " rows start and end at a different place on each row");
    }
  }
  {
    const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const parse = (v) => { const m = v.match(/rgba?\(([^)]+)\)/); if (!m) return null; const a = m[1].split(/[, /]+/).map(Number); return { rgb: a.slice(0, 3), a: a[3] == null || isNaN(a[3]) ? 1 : a[3] }; };
    const over = (top, under) => top.rgb.map((v, i) => v * top.a + under[i] * (1 - top.a));
    const seenDim = new Set(), seenTiny = new Set();
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const t = n.textContent.trim(); if (t.length < 2) continue; const el = n.parentElement; if (!el || !shown(el)) continue;
      if (!el.closest(".wg, .os-bar, .ws-bar, .os-sheet, nav.os-dock")) continue;
      if (el.closest("button:disabled, [aria-disabled=true], canvas, svg, .chart-wrap .overlays, .tv-lightweight-charts")) continue;
      const cs = getComputedStyle(el); const rg = document.createRange(); rg.selectNodeContents(n); const box = rg.getBoundingClientRect();
      if (box.width < 2 || box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) continue;
      const fg = parse(cs.color); if (!fg) continue;
      let op = 1, pic = false; const stack = [];
      // what is behind the text: its ancestors' colours up to the first opaque one (a picture nearer than that, and the
      // text is over a picture; the desk's own gradient, behind an opaque block, is not behind the text)
      let opaque = false;
      for (let x = el; x; x = x.parentElement) { const c = getComputedStyle(x); op *= +c.opacity; if (opaque) continue; if (c.backgroundImage && c.backgroundImage !== "none") { pic = true; break; } const bgc = parse(c.backgroundColor); if (bgc && bgc.a > 0) { stack.push(bgc); if (bgc.a >= 0.99) opaque = true; } }
      if (pic) continue;
      let base = [0, 0, 0]; for (const c of stack.reverse()) base = over(c, base);
      const col = over({ rgb: fg.rgb, a: fg.a * op }, base), L1 = lum(col), L2 = lum(base), cr = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const fs = parseFloat(cs.fontSize), key = name(el);
      if (cr < 4.45 && !seenDim.has(key)) { seenDim.add(key); add("dim", el, cr.toFixed(1) + ":1 at " + fs + "px"); }
      if (fs < 11 && !seenTiny.has(key)) { seenTiny.add(key); add("tiny", el, fs + "px"); }
    }
  }
  if (document.documentElement.scrollWidth > innerWidth + 1) out.unshift({ rule: "page", kind: "page", at: "html", note: document.documentElement.scrollWidth + "px wide in a " + innerWidth + "px window" });
  const seen = new Set();
  return out.filter((f) => { const k = f.rule + "|" + f.at; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 40);
};

const runs = which === "all" ? ["desk", "laptop", "min", "phone", "layers"] : [which];
const found = [];
const b = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
for (const run of runs.filter((r) => r !== "layers")) {
  const phone = run === "phone";
  const pages = only(run === "min" ? blocks : pagesFull);
  // a wallet with positions can be named (WALLET=…): the positions block is then looked at with rows in it
  const size = run === "laptop" ? { width: 1210, height: 650 } : { width: 1440, height: 900 };
  for (const [name, path, kind] of pages) {
    const ctx = await b.newContext(phone ? { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" } : { viewport: size, colorScheme: "dark" });
    await ctx.route("**/api/points/alpha/me", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"gate":false}' }));
    if (process.env.WALLET) await viewAs(ctx, process.env.WALLET);
    const p = await ctx.newPage();
    const err = []; p.on("pageerror", (e) => err.push(String(e).slice(0, 140)));
    await p.goto(base + path, { waitUntil: "domcontentloaded", timeout: 45000 }).catch((e) => err.push("open: " + e.message.slice(0, 80)));
    await p.waitForTimeout(run === "min" ? 4500 : 7500);
    if (process.env.WALLET && path.startsWith("/os") && run !== "min") { await connect(p, process.env.WALLET).catch(() => undefined); await p.waitForTimeout(5000); }
    if (run === "min") {
      // the block alone on its board, at its smallest size; then the board is opened again
      const s = spec[kind];
      const ok = await p.evaluate(({ kind, w, h }) => {
        const id = localStorage.getItem("os-board"); const raw = id && localStorage.getItem("et-ws:" + id); if (!raw) return false;
        const ws = JSON.parse(raw), mine = [...ws.widgets].reverse().find((x) => x.kind === kind); if (!mine) return false;
        ws.widgets = [{ ...mine, x: 0, y: 0, w, h }]; localStorage.setItem("et-ws:" + id, JSON.stringify(ws)); return true;
      }, { kind, w: s.minW, h: s.minH });
      if (!ok) { console.log(`${run.padEnd(5)} ${name.padEnd(20)} (not on the board: skipped)`); await ctx.close(); continue; }
      await p.goto(base + "/os", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(7500);
    }
    if (phone && kind) {
      const tabs = p.locator("nav.os-dock button"); const names = await tabs.allInnerTexts().catch(() => []);
      const want = (spec[kind]?.title || "").toLowerCase(), at = names.findIndex((t) => want && t.toLowerCase().includes(want));
      if (names.length) { await tabs.nth(at >= 0 ? at : names.length - 1).click({ force: true }).catch(() => undefined); await p.waitForTimeout(2500); }
    }
    const f = await p.evaluate(look, phone).catch((e) => [{ rule: "script", kind: "page", at: "", note: String(e).slice(0, 120) }]);
    for (const x of f) found.push({ run, page: name, ...x });
    console.log(`${run.padEnd(5)} ${name.padEnd(20)} ${f.length ? "" : "ok"}${err.length ? " err " + JSON.stringify(err.slice(0, 2)) : ""}${f.slice(0, 6).map((x) => "\n   " + x.rule.padEnd(8) + x.kind.padEnd(10) + x.at.slice(0, 70) + "  " + x.note).join("")}`);
    await ctx.close();
  }
}
// "layers": what a press opens. Every control that says it opens something (aria-haspopup, aria-expanded) is pressed,
// one at a time, on the board as it ships and on a token's board, on a desk and on a phone; on the phone again with
// the trade sheet open, for what opens inside it. What opened is looked at with the same rules, plus two of its own:
//   offscreen   a menu, sheet or popover that runs past the window and does not scroll inside
//   stuck       Escape does not close it
if (runs.includes("layers")) {
  const stages = [["desk", "/os?market=SOL", null], ["desk", "/os?token=" + JUP, null], ["phone", "/os?market=SOL", null], ["phone", "/os?market=SOL", ".os-trade"], ["phone", "/os?token=" + JUP, null]].filter(([dev, path]) => !process.env.ONLY || process.env.ONLY.split(",").some((w) => (dev + " " + path).includes(w)));
  // in the page: the layers open now, and those that run past the window with nothing inside that scrolls
  const layers = () => {
    const open = [...document.querySelectorAll("[role=dialog], [role=menu], [role=listbox], .flyout, .os-menu, .os-sheet, .popover, [data-popover]")].filter((el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 4 && r.height > 4; });
    const off = [];
    for (const el of open) {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      const past = Math.max(0 - r.left, r.right - innerWidth, 0 - r.top, r.bottom - innerHeight);
      const inner = /auto|scroll/.test(cs.overflowY) || /auto|scroll/.test(cs.overflowX) || [...el.querySelectorAll("*")].some((c) => /auto|scroll/.test(getComputedStyle(c).overflowY) && c.scrollHeight > c.clientHeight);
      const pageScrolls = !/fixed/.test(cs.position) && ![...(function* (n) { for (; n; n = n.parentElement) yield n; })(el)].some((n) => getComputedStyle(n).position === "fixed") && document.documentElement.scrollHeight > innerHeight + 4;
      if (past > 6 && !(inner && r.top >= -1 && r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1) && !(pageScrolls && r.left >= -1 && r.right <= innerWidth + 1)) off.push({ at: el.tagName.toLowerCase() + "." + String(el.className).split(" ").slice(0, 2).join("."), past: Math.round(past) });
    }
    return { n: open.length, off };
  };
  for (const [dev, path, first] of stages) {
    const phone = dev === "phone", page = "layers " + dev + " " + path.replace("/os?", "").slice(0, 16) + (first ? " in " + first : "");
    const ctx = await b.newContext(phone ? { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" } : { viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
    await ctx.route("**/api/points/alpha/me", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"gate":false}' }));
    const p = await ctx.newPage();
    const fresh = async () => { await p.goto(base + path, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => undefined); await p.waitForTimeout(6500); if (first) { await p.locator(first).first().click({ timeout: 3000 }).catch(() => undefined); await p.waitForTimeout(900); } };
    await fresh();
    const mark = () => p.evaluate((scope) => { const root = scope ? document.querySelector(".os-sheet.os-ticket, .os-sheet") || document : document; let i = 0; const out = []; for (const el of root.querySelectorAll("[aria-haspopup], [aria-expanded]")) { const cs = getComputedStyle(el), r = el.getBoundingClientRect(); if (cs.display === "none" || cs.visibility === "hidden" || r.width < 4 || r.height < 4 || el.disabled) continue; if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue; el.setAttribute("data-feel", String(i)); out.push((el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || el.className || "?").trim().replace(/\s+/g, " ").slice(0, 36)); i++; } return out; }, !!first);
    let names = await mark(); const base0 = (await p.evaluate(look, phone).catch(() => [])).map((x) => x.rule + x.at), open0 = (await p.evaluate(layers)).n;
    let bad = 0;
    for (let i = 0; i < names.length; i++) {
      const el = p.locator(`[data-feel="${i}"]`).first();
      if (!(await el.count())) { await fresh(); names = await mark(); if (!(await el.count())) continue; }
      const pressed = await el.click({ timeout: 2500 }).then(() => true).catch(() => false);
      if (!pressed) continue;
      await p.waitForTimeout(550);
      const now = await p.evaluate(layers).catch(() => ({ n: 0, off: [] }));
      const f = (await p.evaluate(look, phone).catch(() => [])).filter((x) => !base0.includes(x.rule + x.at));
      for (const x of f) found.push({ run: "layers", page, ...x, note: "after \"" + names[i] + "\": " + x.note });
      for (const o of now.off) found.push({ run: "layers", page, rule: "offscreen", kind: "layer", at: o.at, note: "after \"" + names[i] + "\": " + o.past + "px past the window, nothing inside scrolls" });
      bad += f.length + now.off.length;
      if (f.length + now.off.length) console.log(`   ${dev} after "${names[i]}": ${[...f.map((x) => x.rule + " " + x.at.slice(0, 50) + " " + x.note.slice(0, 60)), ...now.off.map((o) => "offscreen " + o.at + " " + o.past + "px")].slice(0, 4).join(" | ")}`);
      // close it the way a hand would
      if (now.n > open0) {
        await p.keyboard.press("Escape"); await p.waitForTimeout(350);
        const left = (await p.evaluate(layers).catch(() => ({ n: 0 }))).n;
        if (left > open0) { found.push({ run: "layers", page, rule: "stuck", kind: "layer", at: names[i], note: "Escape does not close what \"" + names[i] + "\" opened" }); bad++; console.log(`   ${dev} stuck after "${names[i]}"`); await fresh(); names = await mark(); }
      } else if (await p.evaluate((i) => document.querySelector(`[data-feel="${i}"]`)?.getAttribute("aria-expanded") === "true", i).catch(() => false)) { await el.click({ timeout: 1500 }).catch(() => undefined); await p.waitForTimeout(250); }
      if (!p.url().includes("/os")) { await fresh(); names = await mark(); }
    }
    console.log(`${"layers".padEnd(5)} ${(dev + " " + path.replace("/os?", "").slice(0, 14) + (first ? " +sheet" : "")).padEnd(20)} ${names.length} openers pressed ${bad ? "" : "ok"}`);
    await ctx.close();
  }
}
await b.close();
// one line a fault: the same place found on many pages is one fault
const by = new Map();
for (const f of found) { const k = f.rule + "|" + f.kind + "|" + f.at; const e = by.get(k) || { ...f, runs: new Set(), pages: new Set() }; e.runs.add(f.run); e.pages.add(f.page); by.set(k, e); }
const list = [...by.values()].map((e) => ({ rule: e.rule, kind: e.kind, at: e.at, note: e.note, runs: [...e.runs], pages: [...e.pages].slice(0, 6), seen: e.pages.size }));
fs.writeFileSync("/tmp/feel-reach.json", JSON.stringify(list, null, 1));
const count = {}; for (const e of list) count[e.rule] = (count[e.rule] || 0) + 1;
console.log("\nfaults by kind:", JSON.stringify(count), "· /tmp/feel-reach.json");
process.exit(list.length ? 1 : 0);
