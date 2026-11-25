// Release gate: run from web/ against a deployed origin, e.g. `node scripts/audit-crawl.mjs https://everytick.xyz`. Needs google-chrome and /tmp/et-audit.
import { createRequire } from "node:module"; const require = createRequire(process.cwd() + "/"); const { chromium } = require("playwright-core");
import fs from "node:fs";
const base = process.argv[2] || "http://127.0.0.1:3100", tag = process.argv[3] || "loc";
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const S = (n) => `/tmp/et-audit/ui-${tag}-${n}.png`;
async function mk(w, h, mob) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: mob, hasTouch: mob });
  if (base.includes("127.0.0.1")) {
    const mkts = JSON.parse(fs.readFileSync("/tmp/markets.json", "utf8")).markets;
    await ctx.route("**/api/live/markets", (r) => r.fulfill({ path: "/tmp/markets.json", contentType: "application/json" }));
    await ctx.route("**/api/live/stream*", (r) => r.fulfill({ status: 200, contentType: "text/event-stream", body: "retry: 60000\n\ndata: " + JSON.stringify({ type: "hello", ready: true, markets: mkts, market: mkts[0] }) + "\n\n" }));
  }
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(String(e).slice(0, 200)));
  p.on("response", (r) => { if (r.status() >= 500) errs.push(r.status() + " " + r.url().replace(base, "").slice(0, 80)); });
  return { ctx, p, errs };
}
// ---- desktop
{
  const { ctx, p, errs } = await mk(1440, 900, false);
  await p.goto(base + "/home", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(3500);
  await p.keyboard.press("Control+k"); await p.waitForTimeout(1500);
  await p.screenshot({ path: S("d-empty") });
  const read = async () => p.evaluate(() => [...document.querySelectorAll(".gs-list section")].map((s) => s.querySelector("h4")?.innerText + ": " + [...s.querySelectorAll(".gs-row .gs-who b")].map((x) => x.innerText.replace(/\s+/g, " ")).join(" | ") + (s.querySelector(".gs-note") ? " [" + s.querySelector(".gs-note").innerText + "]" : "")));
  console.log("empty  ", JSON.stringify(await read()));
  for (const q of ["nv", "sol", "bonk", "tok", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "zzqqxx"]) {
    await p.fill(".gs-head input", q); await p.waitForTimeout(q.length > 30 ? 3500 : 3200);
    console.log(q.slice(0, 8).padEnd(8), JSON.stringify(await read()), await p.locator(".gs-none").count() ? "NONE: " + (await p.locator(".gs-none").innerText()) : "");
    if (q === "sol") await p.screenshot({ path: S("d-sol") });
  }
  await p.fill(".gs-head input", "nvda"); await p.waitForTimeout(600);
  await p.keyboard.press("Enter"); await p.waitForTimeout(3500);
  console.log("enter nvda →", p.url().replace(base, ""));
  await p.keyboard.press("/"); await p.waitForTimeout(600);
  console.log("slash opens:", await p.locator(".gs").count(), "recent:", await p.locator(".gs-recent button").allInnerTexts());
  await p.fill(".gs-head input", "bonk"); await p.waitForTimeout(3200);
  await p.locator('.gs-row:has(.gs-ok)').first().click(); const t0 = Date.now();
  await p.waitForSelector(".tk-hero:not(.skeleton) h1", { timeout: 15000 }).catch(() => errs.push("hero never painted"));
  console.log("token page", p.url().replace(base, "").slice(0, 20), "hero after", Date.now() - t0, "ms");
  await p.waitForTimeout(6000); await p.screenshot({ path: S("d-token") });
  console.log("chart note:", await p.locator(".tk-chart-note").allInnerTexts(), "swap out:", await p.locator(".swap-out").innerText().catch(() => ""));
  console.log("desk errs", JSON.stringify([...new Set(errs)].slice(0, 6)));
  await ctx.close();
}
// ---- phone
{
  const { ctx, p, errs } = await mk(390, 844, true);
  const quotes = []; p.on("request", (r) => { if (r.url().includes("/api/swap/quote")) quotes.push(1); });
  await p.goto(base + "/tokens", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(4000);
  await p.locator('header.nav button[aria-label="Search"]').tap(); await p.waitForTimeout(1500);
  await p.screenshot({ path: S("m-empty") });
  await p.fill(".gs-head input", "jup"); await p.waitForTimeout(3200);
  await p.screenshot({ path: S("m-jup") });
  await p.locator('.gs-row:has(.gs-ok)').first().tap(); const t0 = Date.now();
  await p.waitForSelector(".tk-hero:not(.skeleton) h1", { timeout: 15000 }).catch(() => errs.push("hero never painted"));
  console.log("phone token hero after", Date.now() - t0, "ms", p.url().replace(base, "").slice(0, 16));
  await p.waitForTimeout(6000); await p.screenshot({ path: S("m-token") });
  const over = await p.evaluate(() => ({ over: document.documentElement.scrollWidth > innerWidth + 1, clipped: [...document.querySelectorAll(".tk-hero *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length }));
  console.log("phone hero", JSON.stringify(over), "quotes before touching the ticket:", quotes.length);
  await p.goto(base + "/t/So11111111111111111111111111111111111111112", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(6000); await p.screenshot({ path: S("m-sol") });
  await p.goto(base + "/t/11111111111111111111111111111111111111111111", { waitUntil: "domcontentloaded" }); await p.waitForTimeout(7000); await p.screenshot({ path: S("m-unknown") });
  console.log("unknown mint text:", (await p.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 160));
  console.log("phone errs", JSON.stringify([...new Set(errs)].slice(0, 6)));
  await ctx.close();
}
await b.close();
