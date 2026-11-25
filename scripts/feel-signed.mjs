// The terminal with a wallet connected. The other three feel scripts never connect one, so everything behind a
// wallet went unlooked at: on 18 Nov 2026 the owner found History and Funding empty, no way from a position to its
// market and a missing coin picture in one sitting, and the first run of this script found the whole terminal
// crashing for any account that holds PUMP or kPEPE. This looks through real accounts that are trading now (public
// addresses from /api/whales), with a wallet that answers "connect" and refuses every signature (feel-wallet.mjs).
//
//   node scripts/feel-signed.mjs [origin] [desk|phone|both]        (default http://127.0.0.1:3100, both)
// Results: /tmp/feel-signed.json; exits 1 when a check fails.
import { createRequire } from "node:module"; const require = createRequire(process.cwd() + "/");
const pw = require("playwright-core");
import fs from "node:fs";
import { viewAs, connect, walletFromLive } from "./feel-wallet.mjs";
const base = (process.argv[2] || "http://127.0.0.1:3100").replace(/\/$/, ""), which = process.argv[3] || "both";
const PHOENIX = "https://perp-api.phoenix.trade";
const out = [];
const say = (dev, who, what, ok, note = "") => { out.push({ dev, who: who.slice(0, 4), what, ok, note }); console.log(`${dev.padEnd(5)} ${who.slice(0, 4)}… ${(ok === true ? "ok" : ok === false ? "FAILED" : "n/a").padEnd(7)} ${what}${note ? "  — " + note : ""}`); };
const j = (u) => fetch(u, { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

// who to look through: the most recently active trader on SOL, and one who holds a market that trades in hundreds
// (negative size decimals), since that is a kind of account of its own
const pick = async (symbol) => { const w = await j(base + "/api/whales?symbol=" + symbol); const ps = (w?.positions || []); return (ps.find((x) => Number(x.lastTrade) > 0) || ps[0])?.trader || null; };
// and one whose position carries a take profit or a stop (Phoenix's own account of it), since those are read from
// two more kinds of account on chain
const exits = (st) => (st?.snapshot?.subaccounts || []).flatMap((sub) => (sub.positions || []).flatMap((x) => Object.entries(x).filter(([k, v]) => /rigger/.test(k) && Array.isArray(v) && v.length).flatMap(([k, v]) => v.map((t) => ({ symbol: x.symbol, profit: /TakeProfit|takeProfit/.test(k), ticks: Number(t.trigger?.triggerPriceTicks) })))));
const withExits = async () => { const seen = new Set(); for (const sym of ["SOL", "BTC", "ETH"]) { const w = await j(base + "/api/whales?symbol=" + sym); for (const x of (w?.positions || []).slice(0, 12)) { if (seen.has(x.trader)) continue; seen.add(x.trader); const st = await j(PHOENIX + "/v1/trader/state/" + x.trader + "?traderPdaIndex=0"); if (exits(st).length) return x.trader; await new Promise((ok) => setTimeout(ok, 250)); } } return null; };
// ALSO=<wallet,wallet>: accounts of a kind the feed may not hold today (SOL posted as collateral, say)
const people = [...new Set([await pick("SOL"), await pick("PUMP"), await pick("kPEPE"), await withExits(), ...(process.env.ALSO || "").split(",").map((x) => x.trim())].filter(Boolean))];
const ticks = Object.fromEntries(((await j(base + "/api/live/markets"))?.markets || []).map((m) => [m.symbol, { tick: m.tick, dp: m.dp }]));
// What an account is worth, worked out here from Phoenix's own answer and the marks, by none of the product's code:
// USDC, the SOL posted at its price, the isolated margin, and what open positions have made. Until 19 Nov 2026 the
// check below only asked that the screen show "a figure", and the figure was wrong for anyone with SOL posted.
const figure = (t) => { const m = /\$([\d,.]+)([KMB]?)/.exec(t || ""); return m ? Number(m[1].replace(/,/g, "")) * ({ K: 1e3, M: 1e6, B: 1e9 }[m[2]] || 1) : null; };
async function worthOf(state) {
  const mk = Object.fromEntries(((await j(base + "/api/live/markets"))?.markets || []).map((m) => [m.symbol, m]));
  let usd = 0, known = true, held = 0;
  for (const sub of state?.snapshot?.subaccounts || []) {
    usd += Number(sub.collateral || 0) / 1e6;
    for (const c of sub.spotCollaterals || []) { const m = mk[c.symbol]; if (!m?.mark) known = false; else usd += (Number(c.balance) / 10 ** (Number(c.decimals) || 0)) * m.mark; }
    for (const x of sub.positions || []) { const m = mk[x.symbol]; if (!m?.mark) known = false; else { const size = Number(x.basePositionLots) / 10 ** m.baseLotsDecimals; usd += (m.mark - Number(x.entryPriceUsd)) * size; held += Math.abs(size) * m.mark; } }
  }
  return known ? Object.assign(new Number(usd), { held }) : null;
}
// the screen and this script read the marks a few seconds apart: 2% of the figure, or 1% of the positions' value
// (a leveraged account's worth moves that much with its marks), or fifty cents
const close = (a, b) => a != null && b != null && Math.abs(a - b) <= Math.max(0.5, Math.abs(b) * 0.02, (b.held || 0) * 0.01);
if (!people.length) { console.log("no active trader could be read from " + base + "/api/whales"); process.exit(1); }

const b = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
for (const dev of which === "both" ? ["desk", "phone"] : [which]) {
  const phone = dev === "phone";
  for (const who of people) {
    const ctx = await b.newContext(phone ? { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" } : { viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
    await ctx.route("**/api/points/alpha/me", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"gate":false}' }));
    await viewAs(ctx, who); await walletFromLive(ctx);
    const p = await ctx.newPage(); const errs = [];
    p.on("pageerror", (e) => errs.push(String(e).slice(0, 160))); p.on("console", (m) => { if (m.type() === "error" && /RangeError|TypeError|ReferenceError/.test(m.text())) errs.push(m.text().slice(0, 160)); });
    const broke = () => p.locator("text=This view hit a problem").count().then((n) => n > 0);
    const open = async (path) => { await p.goto(base + path, { waitUntil: "domcontentloaded" }); await p.waitForTimeout(5500); const on = await connect(p, who); await p.waitForTimeout(6500); return on; };
    const block = async (kind) => { if (phone) { const tabs = p.locator("nav.os-dock button"), names = await tabs.allInnerTexts(); const at = names.findIndex((t) => new RegExp(kind === "positions" ? "position" : kind, "i").test(t)); if (at >= 0) { await tabs.nth(at).tap(); await p.waitForTimeout(1200); } } const el = p.locator(".wg.kind-" + kind + ":not([hidden])").first(); if (await el.count()) await el.scrollIntoViewIfNeeded().catch(() => undefined); return el; };

    // what the account really holds, asked of Phoenix by this script
    const [state, fills, funding] = await Promise.all([j(PHOENIX + "/v1/trader/state/" + who + "?traderPdaIndex=0"), j(PHOENIX + "/v1/trader/" + who + "/trades-history?limit=50"), j(PHOENIX + "/v1/trader/" + who + "/funding-history?limit=50")]);
    const held = (state?.snapshot?.subaccounts || []).flatMap((s) => (s.positions || []).map((x) => x.symbol));
    const nFills = fills?.data?.length ?? null, nFunding = funding?.events?.length ?? null;

    say(dev, who, "connects, and the board does not break", (await open("/os?market=SOL")) && !(await broke()), errs[0] || "");
    const acct = await block("positions");
    if (!(await acct.count())) { say(dev, who, "the account block is on the board", false); await ctx.close(); continue; }
    const tab = async (name) => { await acct.locator("[role=tab]", { hasText: name }).click(); for (let i = 0; i < 40; i++) { await p.waitForTimeout(250); if (!(await acct.locator(".w-wait").count())) break; } return (await acct.locator(".w-list").innerText().catch(() => "")).replace(/\s+/g, " "); };
    const pos = await tab("Positions"), rows = await acct.locator(".ab-pos").count();
    // (when Phoenix would not answer this script, there is nothing to hold the screen against: not checked, not failed)
    say(dev, who, "Positions lists what the account holds", !state ? null : held.length ? rows > 0 : /No open position/.test(pos), !state ? "Phoenix did not answer the script" : `account holds ${held.length}, block shows ${rows}`);
    const sum = (await acct.locator(".ab-sum").innerText().catch(() => "")).replace(/\s+/g, " ");
    say(dev, who, "the account's value is a figure", /Account value \$[\d,.]+[KMB]?/.test(sum) && (!held.length || !/Account value \$0(\.0+)?( |$)/.test(sum)), sum.slice(0, 70) || "no summary line");
    // An account that quotes with splines (a market maker) is the one kind the chain shows late: its fills settle on
    // chain after Phoenix's own service has counted them, so our reading and Phoenix's differ by what has not
    // settled yet. For it the three comparisons below are not made.
    const maker = Number((await j(base + "/api/live/account?authority=" + who))?.state?.splines) > 0 || (state?.snapshot?.subaccounts || []).some((x) => (x.splines || []).length);
    const wantWorth = state && !maker ? await worthOf(state) : null, shown = figure(/Account value (\S+)/.exec(sum)?.[1]);
    say(dev, who, "… and it is what the account is worth: USDC, SOL posted at its price, open positions", wantWorth == null ? null : close(shown, wantWorth), wantWorth == null ? (maker ? "quotes with splines: the chain shows its fills late" : "Phoenix or the marks did not answer the script") : `screen ${shown}, worked out ${Number(wantWorth).toFixed(2)}`);
    const orders = await tab("Orders");
    say(dev, who, "Orders answers: rows, or a sentence saying none", orders.length > 10 && !(await acct.locator(".w-wait").count()), orders.slice(0, 60));
    const hist = await tab("History"), hRows = await acct.locator(".abt-history .abt-row").count();
    say(dev, who, "History shows the fills Phoenix has", nFills == null ? null : nFills > 0 ? hRows > 0 && /\b(Buy|Sell)\b [\d,.]+ [\d,.]+/.test(hist) : /No trade yet/.test(hist), `Phoenix has ${nFills}, block shows ${hRows}: ${hist.slice(0, 70)}`);
    const fund = await tab("Funding"), fRows = await acct.locator(".abt-funding .abt-row").count();
    say(dev, who, "Funding shows the settlements Phoenix has", nFunding == null ? null : nFunding > 0 ? fRows > 0 && /[+−]\$|<\$0\.01/.test(fund) : /No funding/.test(fund), `Phoenix has ${nFunding}, block shows ${fRows}: ${fund.slice(0, 70)}`);
    say(dev, who, "no tab of the account broke the board", !(await broke()) && !errs.length, errs[0] || "");
    // The lists are tables: on a wide block one line of column names with each figure under its own; on a narrow
    // one each figure carries its name. Until 19 Nov 2026 a position was one run-on sentence no trader could scan.
    await tab("Positions");
    if (rows > 0) {
      const t = await acct.locator(".abt-positions").evaluate((el) => {
        const head = el.querySelector(".abt-head"), heads = head && getComputedStyle(head).display !== "none" ? [...head.querySelectorAll("[role=columnheader]")].filter((h) => getComputedStyle(h).display !== "none" && h.textContent.trim()).map((h) => h.textContent.trim()) : [];
        const row = el.querySelector(".abt-row"), cells = [...row.querySelectorAll("[role=cell][data-l]")].filter((c) => getComputedStyle(c).display !== "none");
        const named = cells.filter((c) => { const b = getComputedStyle(c, "::before").content; return b && b !== "none" && b !== "normal" && b !== '""'; }).length;
        const cut = cells.filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.dataset.l);
        return { heads, cells: cells.length, named, cut };
      });
      const need = ["Size", "Entry", "Liq. price", "PnL", "TP / SL"];
      const ok = t.heads.length ? need.every((n) => t.heads.some((h) => h.startsWith(n))) : t.cells > 0 && t.named === t.cells;
      say(dev, who, "a position's figures are named: by column names, or each by its own label", ok && !t.cut.length, (t.heads.length ? "columns: " + t.heads.join(", ") : `${t.named} of ${t.cells} figures labelled`) + (t.cut.length ? "; cut short: " + t.cut.join(", ") : ""));
    }
    // take profits and stops, as Phoenix has them
    const want = exits(state);
    if (want.length) {
      await tab("Positions");
      // each position's own TP / SL cell, by market: the take profit is its first figure, the stop the one under it
      const cells = Object.fromEntries(await acct.locator(".ab-pos").evaluateAll((rows) => rows.map((r) => [r.querySelector(".ab-mkt b")?.textContent || "", (r.querySelector(".abt-exits")?.textContent || "").replace(/,/g, "")])));
      const missing = want.filter((e) => { const t = ticks[e.symbol]; if (!t) return false; const price = (e.ticks * t.tick).toFixed(Math.max(0, t.dp)); return !(cells[e.symbol] || "").includes(price); });
      say(dev, who, "each position shows the take profit and the stop Phoenix has for it", missing.length === 0, `${want.length} exits, ${missing.length} not shown` + (missing[0] ? `: ${missing[0].symbol} ${missing[0].profit ? "take profit" : "stop"} ${missing[0].ticks} ticks` : ""));
    }

    // a position's market, pressed, is its chart, book and ticket
    await tab("Positions");
    const other = await acct.locator(".ab-pos .ab-mkt b").allInnerTexts().then((n) => n.find((s) => s !== "SOL") || n[0]);
    if (other) {
      await acct.locator(".ab-pos .ab-mkt", { hasText: new RegExp("^" + other + "$") }).first().click(); await p.waitForTimeout(2500);
      const chart = (await p.locator(".wg.kind-chart:not([hidden]) .sympick-btn").first().innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      say(dev, who, "a position's market, pressed, shows that market's chart", chart.includes(other), `pressed ${other}, chart ${chart ? "on " + chart : "not shown"}`);
      if (!phone) { const tk = (await p.locator(".wg.kind-order").innerText().catch(() => "")).replace(/\s+/g, " "); say(dev, who, "… and the ticket is on it, with what is available", tk.includes(other) && /Available \$[\d,.]+/.test(tk), tk.slice(0, 90)); }
    } else say(dev, who, "a position's market, pressed, shows that market's chart", null, "no position to press");

    // the Portfolio board: the wallet's tokens with their pictures, and a position there leads to the trading board
    const on = await open("/os?board=portfolio");
    say(dev, who, "Portfolio connects and does not break", on && !(await broke()), errs[0] || "");
    const wallet = p.locator(".pg-card", { hasText: "Wallet · tokens" }).first();
    if (phone) { const tabs = p.locator("nav.os-dock button"), names = await tabs.allInnerTexts(); const at = names.findIndex((t) => /account|summary|portfolio/i.test(t)); if (at >= 0) { await tabs.nth(at).tap(); await p.waitForTimeout(1500); } }
    for (let i = 0; i < 30 && !(await wallet.locator(".hold-row").count()); i++) await p.waitForTimeout(400);
    const total = (await wallet.locator(".pg-head small").innerText().catch(() => "")).trim();
    // the wallet's holdings are taken from the live site (a local build cannot read them): when that answer failed, not checked
    const liveOk = await fetch("https://everytick.xyz/api/wallet/holdings?owner=" + who, { signal: AbortSignal.timeout(15000) }).then((r) => r.ok).catch(() => false);
    say(dev, who, "the wallet's tokens have a total", !liveOk && !/\$[\d,.]+/.test(total) ? null : /\$[\d,.]+/.test(total), total || "no wallet list");
    // the portfolio's first figure, and the Account sheet's total (wallet tokens plus the Phoenix account)
    const tile = (await p.locator(".pg-grid .card, .pg-grid > *", { hasText: "Account value" }).first().innerText().catch(() => "")).replace(/\s+/g, " ");
    const want2 = state && !maker ? await worthOf(state) : null;
    say(dev, who, "Portfolio's account value is what the account is worth", want2 == null ? null : close(figure(tile), want2), want2 == null ? "not worked out" : `screen ${figure(tile)}, worked out ${Number(want2).toFixed(2)}`);
    const hold = await fetch("https://everytick.xyz/api/wallet/holdings?owner=" + who, { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    await p.locator(".os-wallet").first().click().catch(() => {}); await p.waitForTimeout(5000);
    const sheetTotal = figure((await p.locator("[role=dialog] .wa-total, [role=dialog] .wa-head b.mono, [role=dialog] b.mono").first().innerText().catch(() => "")));
    const want3 = hold && want2 != null ? Object.assign(new Number(Number(hold.total) + Number(want2)), { held: want2.held }) : null;
    say(dev, who, "the Account sheet's total is the wallet's tokens plus what the Phoenix account is worth", want3 == null ? null : close(sheetTotal, want3), want3 == null ? "not worked out" : `screen ${sheetTotal}, worked out ${Number(want3).toFixed(2)} (tokens ${Number(hold.total).toFixed(2)} + account ${Number(want2).toFixed(2)})`);
    const pics = await wallet.locator(".hold-row").evaluateAll((rows) => rows.slice(0, 6).map((r) => { const i = r.querySelector("img"); return (r.querySelector("b")?.textContent || "?") + ":" + (i ? (i.complete && i.naturalWidth > 0 ? "picture" : "broken") : "none"); }));
    say(dev, who, "SOL and the first tokens show their pictures", !pics.length && !liveOk ? null : pics.length > 0 && pics[0].startsWith("SOL:picture") && !pics.some((x) => x.endsWith(":broken")), pics.join(" "));
    await ctx.close();
  }
}
await b.close();
fs.writeFileSync("/tmp/feel-signed.json", JSON.stringify(out, null, 1));
const bad = out.filter((r) => r.ok === false);
console.log(`\n${out.filter((r) => r.ok === true).length} ok · ${bad.length} failed · ${out.filter((r) => r.ok == null).length} not checked · /tmp/feel-signed.json`);
process.exit(bad.length ? 1 : 0);
