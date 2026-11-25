import { chromium } from "playwright-core";
const base = "http://127.0.0.1:3100";
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const jobs = JSON.parse(process.argv[2]);
for (const job of jobs) {
  const page = await browser.newPage({ viewport: { width: job.w || 1600, height: job.h || 1000 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => console.log("PAGEERROR", job.name, e.message));
  page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLE", job.name, m.text().slice(0, 200)); });
  await page.goto(base + job.path, { waitUntil: "domcontentloaded" });
  if (job.theme) await page.evaluate((t) => { localStorage.setItem("et-theme", t); document.documentElement.dataset.theme = t; }, job.theme);
  await page.waitForTimeout(job.wait || 3500);
  for (const step of job.steps || []) {
    if (step.click) await page.click(step.click, { timeout: 4000 }).catch((e) => console.log("CLICKFAIL", job.name, step.click, e.message.split("\n")[0]));
    if (step.key) await page.keyboard.press(step.key);
    if (step.type) await page.keyboard.type(step.type);
    await page.waitForTimeout(step.wait || 600);
  }
  await page.screenshot({ path: `/tmp/shots/${job.name}.png` });
  await page.close();
}
await browser.close();
