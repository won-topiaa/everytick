import { chromium } from "playwright-core";

const base = process.env.BASE_URL || "http://127.0.0.1:3100";
const routes = ["/", "/markets", "/portfolio", "/liquidations", "/points", "/referral", "/account", "/positions", "/alerts"];
const widths = [390, 768, 1280, 1440, 1920];
const themes = ["light", "dark"];
const selector = "button, summary, .nav a, .nav-links a, .mob-nav a, .pill, .chip, .points-chip, .lev, .search-btn, .deposit, .wallet-btn, .go";

const browser = await chromium.launch({ executablePath: "/usr/local/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const overflows = [];
let checked = 0;
for (const theme of themes) {
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: width < 500 ? 844 : 900 } });
    for (const route of routes) {
      await page.goto(base + route, { waitUntil: "domcontentloaded" });
      await page.evaluate((next) => {
        localStorage.setItem("et-theme", next);
        document.documentElement.dataset.theme = next;
      }, theme);
      await page.waitForTimeout(700);
      const found = await page.evaluate((sel) => {
        const bad = [];
        let n = 0;
        for (const el of document.querySelectorAll(sel)) {
          const style = getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 1 || rect.height < 1) continue;
          const parent = el.parentElement;
          if (!parent) continue;
          const box = parent.getBoundingClientRect();
          if (box.width < 1 || box.height < 1) continue;
          n += 1;
          const over = rect.left < box.left - 1 || rect.right > box.right + 1 || rect.top < box.top - 1 || rect.bottom > box.bottom + 1;
          if (over) {
            bad.push({
              text: (el.innerText || el.getAttribute("aria-label") || el.className || "").replace(/\s+/g, " ").slice(0, 60),
              tag: el.tagName,
              cls: String(el.className).slice(0, 40),
              rect: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.right), Math.round(rect.bottom)],
              parent: [Math.round(box.left), Math.round(box.top), Math.round(box.right), Math.round(box.bottom)],
            });
          }
        }
        return { n, bad };
      }, selector);
      checked += found.n;
      for (const item of found.bad) overflows.push({ theme, width, route, ...item });
    }
    await page.close();
  }
}
await browser.close();
const groups = {};
for (const item of overflows) groups[item.cls || item.tag] = (groups[item.cls || item.tag] || 0) + 1;
const report = { checked, overflows: overflows.length, groups, items: overflows.slice(0, 12) };
console.log(JSON.stringify(report, null, 2));
process.exit(overflows.length === 0 ? 0 : 1);
