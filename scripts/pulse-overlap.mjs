import { chromium } from "playwright-core";

const base = process.env.BASE_URL || "http://127.0.0.1:3100";
const browser = await chromium.launch({ executablePath: "/usr/local/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(() => localStorage.setItem("et-theme", "dark"));
await page.goto(base + "/", { waitUntil: "domcontentloaded" });
await page.waitForSelector("textarea[aria-label='Ask Pulse']");
await page.fill("textarea[aria-label='Ask Pulse']", "Long SOL 5x with $200");
await page.click(".composer-send");
await page.waitForSelector("text=Apply to Trade");
await page.click("text=Apply to Trade");
await page.waitForTimeout(500);

const report = await page.evaluate(() => {
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const visible = (el) => {
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && r.width > 2 && r.height > 2;
  };
  const area = (a, b) => {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 2 && h > 2 ? w * h : 0;
  };
  const inside = (child, parent) => child.left >= parent.left - 2 && child.right <= parent.right + 2 && child.top >= parent.top - 2 && child.bottom <= parent.bottom + 2;
  const pulse = document.querySelector(".pulse");
  const ticket = document.querySelector(".ticket");
  const book = document.querySelector(".book");
  const chart = document.querySelector(".chart-col");
  const chip = document.querySelector(".chart-chip");
  const cards = [...document.querySelectorAll(".order-card")].filter(visible);
  const msgs = [...document.querySelectorAll(".pulse-msg")].filter(visible);
  const problems = [];
  if (!pulse || !visible(pulse)) problems.push("Pulse dock is not visible");
  const pulseBox = pulse ? box(pulse) : null;
  const peers = [["ticket", ticket], ["book", book], ["chart", chart]].filter(([, el]) => el && visible(el));
  if (pulseBox) {
    for (const [name, el] of peers) {
      if (area(pulseBox, box(el)) > 0) problems.push("Pulse overlaps " + name);
    }
  }
  for (const card of cards) {
    if (pulseBox && !inside(box(card), pulseBox)) problems.push("Order card is outside the Pulse dock");
  }
  for (const msg of msgs) {
    if (pulseBox && !inside(box(msg), pulseBox)) problems.push("A Pulse message is outside the dock");
  }
  if (chip && visible(chip)) problems.push("A chart popup is open");
  const sell = [...document.querySelectorAll(".oline .tag")].some((el) => /sell limit/i.test(el.textContent || ""));
  if (sell) problems.push("A sell-limit line is on the chart");
  const labels = [...document.querySelectorAll(".oline .tag")].map((el) => (el.textContent || "").trim());
  return { problems, labels, cards: cards.length, messages: msgs.length };
});
console.log(JSON.stringify(report, null, 2));
await browser.close();
if (report.problems.length) process.exit(1);
