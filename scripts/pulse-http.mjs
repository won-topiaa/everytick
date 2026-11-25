import { chromium } from "playwright-core";
import { networkInterfaces } from "node:os";

function lanIp() {
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) return net.address;
    }
  }
  return "";
}

const host = process.env.PULSE_HOST || lanIp();
const port = process.env.PULSE_PORT || "3100";
if (!host) {
  console.error("No LAN address");
  process.exit(1);
}
const url = `http://${host}:${port}/`;
const browser = await chromium.launch({ executablePath: "/usr/local/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(() => localStorage.setItem("et-theme", "dark"));
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
const secure = await page.evaluate(() => ({
  isSecure: window.isSecureContext,
  hasUUID: typeof crypto.randomUUID === "function",
}));
if (secure.isSecure || secure.hasUUID) {
  console.error("Expected a non-secure page without randomUUID", secure, url);
  await browser.close();
  process.exit(1);
}
await page.waitForSelector("textarea[aria-label='Ask Pulse']", { timeout: 15000 });
await page.fill("textarea[aria-label='Ask Pulse']", "Long SOL 5x with $200");
await page.click(".composer-send");
await page.waitForSelector(".pulse .order-card", { timeout: 15000 });
const before = await page.evaluate(() => {
  const card = document.querySelector(".order-card");
  const ticket = document.querySelector(".ticket");
  const text = card?.textContent || "";
  const apply = [...document.querySelectorAll(".order-card button")].find((el) => /Apply to Trade/.test(el.textContent || ""));
  return {
    text,
    ticket: ticket?.textContent || "",
    apply: !!apply && apply.classList.contains("deposit"),
  };
});
if (!/Review it, then apply it/.test(before.text) || /on the chart/.test(before.text) || !before.apply || !/0\.02%/.test(before.text) || /bps/i.test(before.text) || !/0\.02%/.test(before.ticket) || /bps/i.test(before.ticket)) {
  console.error("Copy before apply is wrong", before.text.slice(0, 220), before.ticket.slice(0, 180));
  await browser.close();
  process.exit(1);
}
await page.waitForFunction(() => {
  const empty = document.querySelector(".sdk-empty");
  const share = Number(document.querySelector(".sdk-canvas-host")?.dataset.candleShare || "0");
  return empty?.textContent === "" && share >= 0.5;
}, null, { timeout: 20000 });
await page.waitForTimeout(400);
await page.screenshot({ path: "/opt/cursor/artifacts/v4-trade-pulse-before-apply.png" });
await page.click("text=Apply to Trade");
await page.waitForSelector("text=Applied to Trade", { timeout: 8000 });
await page.waitForTimeout(1200);
const result = await page.evaluate(() => {
  const inside = (child, parent) => {
    const a = child.getBoundingClientRect();
    const b = parent.getBoundingClientRect();
    return a.width > 2 && a.left >= b.left - 2 && a.right <= b.right + 2 && a.top >= b.top - 2 && a.bottom <= b.bottom + 2;
  };
  const pulse = document.querySelector(".pulse");
  const card = document.querySelector(".order-card");
  const ticket = document.querySelector(".ticket");
  const host = document.querySelector(".sdk-canvas-host");
  const ticketSize = document.querySelector(".size-box input")?.value || "";
  const tags = [...document.querySelectorAll(".oline .tag")].map((el) => (el.textContent || "").trim());
  const chart = document.querySelector(".chart-col");
  const visibleLine = (label) => {
    const el = [...document.querySelectorAll(".oline .tag")].find((node) => (node.textContent || "").includes(label));
    if (!el || !chart) return false;
    const y = el.getBoundingClientRect();
    const box = chart.getBoundingClientRect();
    return y.top >= box.top && y.bottom <= box.bottom;
  };
  const edgeOf = (label) => [...document.querySelectorAll(".edge-mark")].find((el) => (el.textContent || "").includes(label) && chart && inside(el, chart));
  const priceTop = Number(host?.dataset.priceTop || "NaN");
  const priceBottom = Number(host?.dataset.priceBottom || "NaN");
  const bodyLow = Number(host?.dataset.bodyLow || "NaN");
  const bodyHigh = Number(host?.dataset.bodyHigh || "NaN");
  const axisTop = Math.max(priceTop, priceBottom);
  const axisBottom = Math.min(priceTop, priceBottom);
  const axis = axisTop - axisBottom;
  const visibleBodies = Math.max(0, Math.min(bodyHigh, axisTop) - Math.max(bodyLow, axisBottom));
  const cardText = card?.textContent || "";
  const ticketText = ticket?.textContent || "";
  return {
    cardInside: !!(pulse && card && inside(card, pulse)),
    ticketSize,
    tags,
    entry: visibleLine("Entry"),
    tp: visibleLine("TP") || !!edgeOf("TP"),
    sl: visibleLine("SL") || !!edgeOf("SL"),
    liq: !!edgeOf("Liq"),
    afterCopy: /ready in your ticket/.test(cardText) && /on the chart/.test(cardText) && !/Review it, then apply/.test(cardText),
    fee: /0\.02%/.test(cardText) && /0\.02%/.test(ticketText) && !/bps/i.test(cardText) && !/bps/i.test(ticketText),
    chip: !!document.querySelector(".chart-chip"),
    candleShare: axis > 0 ? visibleBodies / axis : 0,
    priceTop, priceBottom, bodyLow, bodyHigh,
    edge: [...document.querySelectorAll(".edge-mark")].map((el) => (el.textContent || "").trim()),
  };
});
console.log(JSON.stringify({ url, secure, result }, null, 2));
await page.screenshot({ path: "/opt/cursor/artifacts/v4-01-trade-pulse-dark.png" });
const liqMark = page.locator(".edge-mark", { hasText: "Liq" });
await liqMark.click();
await page.waitForTimeout(700);
const scrolled = await page.evaluate(() => {
  const chart = document.querySelector(".chart-col");
  const el = [...document.querySelectorAll(".oline .tag")].find((node) => (node.textContent || "").includes("Liq"));
  if (!el || !chart) return false;
  const y = el.getBoundingClientRect();
  const box = chart.getBoundingClientRect();
  return y.top >= box.top && y.bottom <= box.bottom;
});
await browser.close();
const ok = result.cardInside && Number(result.ticketSize) > 0 && result.entry && result.tp && result.sl && result.liq && result.afterCopy && result.fee && !result.chip && result.candleShare >= 0.5 && scrolled;
if (!ok) {
  console.error("Pulse check failed", { scrolled });
  process.exit(1);
}
