// How much a person must read, know and decide before each kind of money moves. For each action panel of the
// terminal (a perp order, a token swap, a share, lending, a pool, a prediction, a plan) as it first shows, without a
// wallet: the fields to fill, the things that can be pressed, the figures on screen, the words, and how many of the
// words are terms a person who has only used a bank's app would not know. A measure to steer by, not a verdict:
// an expert's ticket should score high on purpose; the question is what the first screen asks of someone new.
//   node scripts/measure-ease.mjs [origin] [desk|phone]      → /tmp/measure-ease.json
import { createRequire } from "node:module"; const require = createRequire(process.cwd() + "/");
const pw = require("playwright-core");
import fs from "node:fs";
const base = (process.argv[2] || "http://127.0.0.1:3100").replace(/\/$/, ""), dev = process.argv[3] || "desk";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
// [what a person wants, where, the block, a press that opens its form (when the block first shows a list)]
const TASKS = [
  ["Open a perp position", "/os?market=SOL", "order", null],
  ["Buy a token", "/os?token=" + JUP, "order", null],
  ["Buy a share (NVDA)", "/os?board=stocks", "order", null],
  ["Lend or stake for yield", "/os?add=earn", "earn", "tr[role=button], .lend-table tbody tr, table tbody tr"],
  ["Provide liquidity", "/os?add=lp", "lp", ".tkpick button, button:has-text('JUP')"],
  ["Bet on an outcome", "/os?add=predict", "predict", ".pd-px"],
];
// terms of the trade: each is one thing a newcomer has to already know (matched as whole words, any case)
const JARGON = ["leverage", "cross", "isolated", "margin", "liquidation", "liq", "funding", "reduce only", "post", "ioc", "slippage", "impact", "take profit", "stop loss", "tp", "sl", "mark", "oracle", "collateral", "apy", "apr", "ltv", "health", "borrow", "supply", "utilization", "pool", "bin", "range", "fee tier", "tvl", "impermanent", "route", "priority", "long", "short", "maker", "taker", "notional", "breakeven", "open interest", "basis", "perp", "perps", "dlmm", "clmm", "vault", "lst", "stake", "unstake", "epoch", "bps", "limit", "market order", "twap", "scaled", "trigger", "spread", "depth", "position", "pnl", "yield", "multiply", "loop", "hedge", "delta"];
const b = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const out = [];
for (const [task, path, kind, then] of TASKS) {
  const phone = dev === "phone";
  const ctx = await b.newContext(phone ? { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" } : { viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  await ctx.route("**/api/points/alpha/me", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"gate":false}' }));
  const p = await ctx.newPage();
  await p.goto(base + path, { waitUntil: "domcontentloaded" }).catch(() => undefined); await p.waitForTimeout(8000);
  if (phone) { if (kind === "order") { await p.locator(".os-trade").first().tap().catch(() => undefined); await p.waitForTimeout(900); } else { const tabs = p.locator("nav.os-dock button"); const n = await tabs.count(); if (n) { await tabs.nth(n - 1).tap().catch(() => undefined); await p.waitForTimeout(1500); } } }
  if (then) {
    // the block first shows a list of what there is; the form is one press in. Counted from the form.
    const blk = p.locator(".wg.kind-" + kind + ":not([hidden])").last();
    const row = blk.locator(then).first();
    if (await row.count()) { await row.click({ timeout: 3000 }).catch(() => undefined); await p.waitForTimeout(kind === "lp" ? 6000 : 1800); }
  }
  const m = await p.evaluate(({ kind, JARGON, phone }) => {
    const all = phone && kind === "order" ? [...document.querySelectorAll(".os-sheet.os-ticket")] : [...document.querySelectorAll(".wg.kind-" + kind + ":not([hidden])")];
    const el = all[all.length - 1]; if (!el) return null;
    const shown = (e) => { const cs = getComputedStyle(e), r = e.getBoundingClientRect(); return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 2 && r.height > 2; };
    const text = (el.innerText || "").replace(/\s+/g, " ").trim(), low = " " + text.toLowerCase().replace(/[^a-z0-9%$ ]/g, " ").replace(/\s+/g, " ") + " ";
    const fields = [...el.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=hidden]), textarea")].filter(shown);
    const press = [...el.querySelectorAll("button, [role=button], [role=tab], [role=radio], select, input[type=checkbox], input[type=radio], input[type=range], a[href]")].filter(shown).filter((e) => !e.closest(".wg-head"));
    const jargon = JARGON.filter((w) => low.includes(" " + w + " "));
    return { fields: fields.length, press: press.length, figures: (text.match(/[$+−-]?\d[\d,.]*[%KMBx×]?/g) || []).length, words: text.split(" ").filter((w) => /[A-Za-z]/.test(w)).length, jargon: jargon.length, terms: jargon, says: /you (get|pay|receive|buy|sell)|you'd|costs? you|to you/i.test(text), height: Math.round(el.scrollHeight), screens: +(el.scrollHeight / (phone ? 780 : 900)).toFixed(2) };
  }, { kind, JARGON, phone });
  out.push({ task, kind, ...(m || { missing: true }) });
  console.log(task.padEnd(26), m ? `fields ${String(m.fields).padStart(2)}  to press ${String(m.press).padStart(3)}  figures ${String(m.figures).padStart(3)}  words ${String(m.words).padStart(4)}  terms ${String(m.jargon).padStart(2)}  says the outcome: ${m.says ? "yes" : "no "}  ${m.screens} screens  [${m.terms.slice(0, 9).join(", ")}]` : "(block not found)");
  await ctx.close();
}
await b.close();
fs.writeFileSync("/tmp/measure-ease-" + dev + ".json", JSON.stringify(out, null, 1));
