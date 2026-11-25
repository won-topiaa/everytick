// What reading a trader's account costs a page: requests, bytes and the time from "connected" to positions on screen,
// on the trading board for 40 s, with the read-only test wallet (scripts/feel-wallet.mjs) on a real account.
//   node scripts/measure-account.mjs [origin] [address]
import { createRequire } from "node:module"; const require = createRequire(process.cwd() + "/");
const pw = require("playwright-core");
import { viewAs, connect, walletFromLive, activeTrader } from "./feel-wallet.mjs";
const base = (process.argv[2] || "http://127.0.0.1:3100").replace(/\/$/, ""), who = process.argv[3] || await activeTrader(base, "kPEPE");
const b = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
await ctx.route("**/api/points/alpha/me", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"gate":false}' }));
await viewAs(ctx, who); await walletFromLive(ctx);
const p = await ctx.newPage(); const seen = [];
p.on("response", async (r) => { const u = r.url(); if (!u.includes("/api/live/account")) return; const body = await r.body().catch(() => Buffer.alloc(0)); seen.push({ t: Date.now(), status: r.status(), bytes: body.length, light: u.includes("light=1"), same: body.length < 80 && body.includes("same"), ms: r.request().timing().responseEnd }); });
await p.goto(base + "/os?market=SOL", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(6000);
const t0 = Date.now(); await connect(p, who);
await p.locator(".wg.kind-positions .ab-pos").first().waitFor({ timeout: 20000 }).catch(() => undefined);
const first = Date.now() - t0 - 1500;   // connect() waits 1.5 s after the press before it returns
const from = Date.now(); await p.waitForTimeout(40_000);
const win = seen.filter((x) => x.t >= from), ok = win.filter((x) => x.status === 200);
const ms = ok.map((x) => x.ms).filter((x) => x > 0).sort((a, b) => a - b);
console.log(JSON.stringify({ who: who.slice(0, 4) + "…", positionsShownAfterMs: first, in40s: { requests: win.length, failed: win.length - ok.length, unchanged: win.filter((x) => x.same).length, bytes: win.reduce((a, x) => a + x.bytes, 0), medianMs: Math.round(ms[Math.floor(ms.length / 2)] || 0), maxMs: Math.round(ms[ms.length - 1] || 0) } }));
await b.close();
