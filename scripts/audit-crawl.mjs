// Release gate: run from web/ against a deployed origin, e.g. `node scripts/audit-crawl.mjs https://everytick.xyz`. Needs google-chrome and /tmp/et-audit.
import { createRequire } from "node:module"; const require = createRequire(process.cwd() + "/"); const { chromium } = require("playwright-core");
const base = process.argv[2] || "https://everytick.xyz", tag = process.argv[3] || "live";
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const pulse = await fetch(base + "/api/tokens/pulse").then((r) => r.json()).catch(() => ({}));
const tr = await fetch(base + "/api/tokens/trending?list=trending").then((r) => r.json()).catch(() => ({}));
const pick = (l, n) => (l || []).slice(0, n).map((t) => t.mint);
const mints = [...pick(pulse.fresh, 2), ...pick(pulse.stretch, 2), ...pick(pulse.migrated, 2), ...pick(tr.items, 3), "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "So11111111111111111111111111111111111111112", "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij"];
const pages = [["home", "/home"], ["tokens", "/tokens"], ["trade", "/trade"], ["trade-nvda", "/trade/NVDA"], ["stocks", "/stocks"], ["portfolio", "/portfolio"], ["points", "/points"], ...mints.map((m, i) => ["t" + i, "/t/" + m])];
const all = {};
for (const [dev, w, h] of [["mob", 390, 844], ["desk", 1440, 900]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: dev === "mob", hasTouch: dev === "mob" });
  for (const [name, path] of pages) {
    if (dev === "desk" && name.startsWith("t") && name !== "trade" && name !== "trade-nvda" && name !== "tokens" && Number(name.slice(1)) > 3) continue;
    const p = await ctx.newPage(); const bad = [], slow = [], errs = []; const t0 = Date.now(); const started = new Map();
    p.on("request", (r) => started.set(r, Date.now()));
    p.on("response", (r) => { const u = r.url().replace(base, ""); const dt = Date.now() - (started.get(r.request()) || Date.now()); if (r.status() >= 400) bad.push(r.status() + " " + u.slice(0, 90)); else if (dt > 1500 && u.startsWith("/api")) slow.push(dt + "ms " + u.slice(0, 70)); });
    p.on("requestfailed", (r) => { const u = r.url().replace(base, ""); if (!/stream|events/.test(u)) bad.push("FAIL " + u.slice(0, 80) + " " + (r.failure()?.errorText || "")); });
    p.on("pageerror", (e) => errs.push(String(e).slice(0, 160)));
    p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errs.push("c:" + m.text().slice(0, 140)); });
    await p.goto(base + path, { waitUntil: "domcontentloaded" }).catch((e) => errs.push("nav " + e.message.slice(0, 80)));
    const dcl = Date.now() - t0;
    await p.waitForTimeout(2500); await p.screenshot({ path: `/tmp/et-audit/${tag}-${name}-${dev}-2s.png` });
    await p.waitForTimeout(6500); await p.screenshot({ path: `/tmp/et-audit/${tag}-${name}-${dev}-9s.png` });
    const m = await p.evaluate(() => ({ skel: document.querySelectorAll(".skeleton, [class*=skeleton]").length, text: document.body.innerText.replace(/\s+/g, " ").match(/Could not load[^.]*\.|Feed hiccup[^.]*|unavailable|Something went wrong[^.]*|No data[^.]*|Loading[^.]{0,30}|Connecting…|reconnecting/gi) || [], over: document.documentElement.scrollWidth > innerWidth + 1 })).catch(() => null);
    console.log(dev, name.padEnd(11), "dcl", dcl + "ms", JSON.stringify(m), bad.length ? "\n   BAD " + JSON.stringify([...new Set(bad)].slice(0, 6)) : "", slow.length ? "\n   SLOW " + JSON.stringify(slow.slice(0, 5)) : "", errs.length ? "\n   ERR " + JSON.stringify([...new Set(errs)].slice(0, 4)) : "");
    await p.close();
  }
  await ctx.close();
}
await b.close();
