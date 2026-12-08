// Run against a local server: CHROME_PATH=/path/to/chrome node scripts/test-product-tour.mjs [origin]
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const origin = process.argv[2] || "http://127.0.0.1:3100";
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true });
const names = ["Trenches", "Explore", "Stocks & Pre-IPO", "Wallet Tracker", "X Callouts", "Portfolio", "Intent Engine"];
async function open(viewport) {
  const context = await browser.newContext({ viewport });
  await context.route("**/api/points/alpha/me", route => route.fulfill({ json: { gate: false } }));
  const page = await context.newPage();
  await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
  await page.locator(".tr-tour").waitFor({ timeout: 60000 });
  return { context, page };
}
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
    const { context, page } = await open(viewport);
    const card = page.locator(".tr-tour");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Skip tour");
    for (let i = 0; i < names.length; i++) {
      assert.equal(await card.locator("h2").textContent(), names[i]);
      const bounds = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
        return { item: rect('.tr-nav [data-tour-current="true"]'), nav: rect(".tr-nav"), card: rect(".tr-tour"), arrow: rect(".tr-tour-arrow"), width: innerWidth, height: innerHeight };
      });
      assert(bounds.item.left >= bounds.nav.left - 1 && bounds.item.right <= bounds.nav.right + 1, JSON.stringify(bounds));
      assert(bounds.card.left >= 0 && bounds.card.right <= bounds.width && bounds.card.bottom <= bounds.height, JSON.stringify(bounds));
      assert(Math.abs(bounds.arrow.left + bounds.arrow.width / 2 - (bounds.item.left + bounds.item.width / 2)) <= 1, JSON.stringify(bounds));
      assert(bounds.arrow.top >= bounds.item.bottom && bounds.arrow.bottom <= bounds.card.top + 1, JSON.stringify(bounds));
      if (viewport.width === 1440 && i === 4) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(100);
        const visible = await page.evaluate(() => {
          const item = document.querySelector('[data-tour-current="true"]').getBoundingClientRect();
          const nav = document.querySelector(".tr-nav").getBoundingClientRect();
          return item.left >= nav.left - 1 && item.right <= nav.right + 1;
        });
        assert(visible, "Current tab must remain visible after resizing");
        await page.setViewportSize(viewport);
      }
      if (i === 1) {
        await card.getByRole("button", { name: "Back" }).click();
        assert.equal(await card.locator("h2").textContent(), names[0]);
        await card.getByRole("button", { name: "Next" }).click();
      }
      await card.getByRole("button", { name: i === names.length - 1 ? "Done" : "Next" }).click();
    }
    assert.equal(await page.evaluate(() => localStorage.getItem("et-product-tour-v1")), "done");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".tr-nav").waitFor();
    await page.waitForTimeout(500);
    assert.equal(await card.count(), 0);
    await context.close();
    console.log(`Completion and layout: ${viewport.width}x${viewport.height}`);
  }
  for (const method of ["skip", "escape", "selection"]) {
    const { context, page } = await open({ width: 1440, height: 900 });
    if (method === "skip") await page.getByRole("button", { name: "Skip tour" }).click();
    else if (method === "escape") await page.keyboard.press("Escape");
    else await page.locator('.tr-nav [data-tour-id="explore"]').click();
    assert.equal(await page.locator(".tr-tour").count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("et-product-tour-v1")), "done");
    if (method === "selection") assert(await page.locator('.tr-nav [data-tour-id="explore"]').evaluate(el => el.classList.contains("on")));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".tr-nav").waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.locator(".tr-tour").count(), 0);
    await context.close();
    console.log(`Dismissal: ${method}`);
  }
} finally {
  await browser.close();
}
