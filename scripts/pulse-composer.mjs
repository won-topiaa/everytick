import { chromium } from "playwright-core";

const base = process.env.BASE_URL || "http://127.0.0.1:3100";
const widths = [390, 768, 1280, 1440, 1920];
const themes = ["light", "dark"];
const browser = await chromium.launch({ executablePath: "/usr/local/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const problems = [];

function shot(name) {
  return "/opt/cursor/artifacts/" + name + ".png";
}

async function openDock(page, width) {
  if (width <= 860) {
    await page.click(".pulse-fab");
    await page.waitForSelector(".pulse-sheet .composer", { timeout: 10000 });
    return ".pulse-sheet .pulse";
  }
  await page.waitForSelector(".body-row .composer", { timeout: 10000 });
  return ".body-row .pulse";
}

async function measure(page, dockSelector) {
  return page.evaluate((dockSelector) => {
    const dock = document.querySelector(dockSelector);
    const card = dock?.querySelector(".composer");
    const send = dock?.querySelector(".composer-send");
    const context = dock?.querySelector(".composer-context");
    const attach = dock?.querySelector(".composer-attach");
    const field = dock?.querySelector("textarea");
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const issues = [];
    if (!dock || !card || !send || !context || !attach || !field) {
      issues.push("Composer is missing");
      return { issues };
    }
    const dockBox = box(dock);
    const cardBox = box(card);
    const sendBox = box(send);
    const contextBox = box(context);
    const attachBox = box(attach);
    if (Math.abs(sendBox.height - contextBox.height) > 1 || Math.abs(sendBox.height - attachBox.height) > 1) {
      issues.push("Send height " + sendBox.height.toFixed(1) + " chip " + contextBox.height.toFixed(1) + " attach " + attachBox.height.toFixed(1));
    }
    if (Math.abs(sendBox.height - 32) > 1) issues.push("Send is not 32px");
    const canvas = document.createElement("canvas").getContext("2d");
    for (const el of [context, attach, send]) {
      const style = getComputedStyle(el);
      canvas.font = style.font;
      const text = (el.textContent || "").trim();
      const width = canvas.measureText(text).width;
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (width > room + 1) issues.push("Clipped " + text);
    }
    const fieldStyle = getComputedStyle(field);
    const placeholder = field.getAttribute("placeholder") || "";
    canvas.font = fieldStyle.font;
    const placeholderWidth = canvas.measureText(placeholder).width;
    const fieldRoom = field.clientWidth - parseFloat(fieldStyle.paddingLeft) - parseFloat(fieldStyle.paddingRight);
    if (placeholder !== "Ask Pulse or type / for commands") issues.push("Placeholder copy");
    if (parseFloat(fieldStyle.fontSize) !== 14) issues.push("Field text is " + fieldStyle.fontSize);
    if (parseFloat(getComputedStyle(field, "::placeholder").fontSize) !== 14) issues.push("Placeholder text is not 14px");
    const probe = document.createElement("span");
    probe.style.color = "var(--muted)";
    dock.appendChild(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    if (getComputedStyle(field, "::placeholder").color !== muted) issues.push("Placeholder is not muted");
    if (placeholderWidth > fieldRoom + 1) issues.push("Placeholder wraps " + Math.round(placeholderWidth) + ">" + Math.round(fieldRoom));
    if (!field.value && Math.abs(box(field).height - 44) > 2) issues.push("Empty field is " + box(field).height.toFixed(1) + "px");
    const suggestions = [...dock.querySelectorAll(".suggest-chip")];
    if (suggestions.length === 4) {
      const tops = suggestions.map((el) => Math.round(box(el).top));
      const rows = [...new Set(tops)];
      const widths = suggestions.map((el) => Math.round(box(el).width));
      if (rows.length !== 2) issues.push("Suggestion rows " + rows.length);
      if (Math.max(...widths) - Math.min(...widths) > 2) issues.push("Suggestion widths differ");
      for (const el of suggestions) {
        const style = getComputedStyle(el);
        canvas.font = style.font;
        const text = (el.textContent || "").trim();
        const gap = parseFloat(style.letterSpacing);
        const extra = Number.isFinite(gap) ? gap * Math.max(0, text.length - 1) : 0;
        const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        if (canvas.measureText(text).width + extra > room + 1) issues.push("Suggestion clipped " + text);
      }
    }
    if (Math.abs(cardBox.left - dockBox.left - 12) > 1.5) issues.push("Left margin " + (cardBox.left - dockBox.left).toFixed(1));
    if (Math.abs(dockBox.right - cardBox.right - 12) > 1.5) issues.push("Right margin " + (dockBox.right - cardBox.right).toFixed(1));
    if (Math.abs(dockBox.bottom - cardBox.bottom - 12) > 1.5) issues.push("Bottom margin " + (dockBox.bottom - cardBox.bottom).toFixed(1));
    if (cardBox.top < dockBox.top - 1 || cardBox.bottom > dockBox.bottom + 1) issues.push("Composer is outside the dock");
    const controls = [...dock.querySelectorAll(".composer-bar button, .suggest-chip, .slash-menu button, .context-menu button")];
    for (const el of controls) {
      const rect = box(el);
      const parent = box(el.parentElement);
      if (rect.left < parent.left - 1 || rect.right > parent.right + 1 || rect.top < parent.top - 1 || rect.bottom > parent.bottom + 1) {
        issues.push("Overflow " + (el.textContent || "").trim().slice(0, 40));
      }
      if (rect.left < dockBox.left - 1 || rect.right > dockBox.right + 1 || rect.bottom > dockBox.bottom + 1 || rect.top < dockBox.top - 1) {
        issues.push("Outside dock " + (el.textContent || "").trim().slice(0, 40));
      }
    }
    const row = [...dock.querySelectorAll(".composer-bar button, .composer-hint")].filter((el) => getComputedStyle(el).display !== "none");
    for (let i = 0; i < row.length; i++) {
      for (let j = i + 1; j < row.length; j++) {
        const a = box(row[i]);
        const b = box(row[j]);
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 1 && h > 1) issues.push("Overlap " + (row[i].textContent || "").trim().slice(0, 20) + " / " + (row[j].textContent || "").trim().slice(0, 20));
      }
    }
    const menu = dock.querySelector(".slash-menu");
    if (menu) {
      const menuBox = box(menu);
      if (menuBox.left < dockBox.left - 1 || menuBox.right > dockBox.right + 1 || menuBox.top < dockBox.top - 1) issues.push("Slash menu is outside the dock");
    }
    return {
      issues,
      send: Math.round(sendBox.height),
      chip: Math.round(contextBox.height),
      margins: {
        left: Math.round(cardBox.left - dockBox.left),
        right: Math.round(dockBox.right - cardBox.right),
        bottom: Math.round(dockBox.bottom - cardBox.bottom),
      },
    };
  }, dockSelector);
}

for (const theme of themes) {
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: width < 500 ? 844 : 900 } });
    await page.addInitScript((next) => localStorage.setItem("et-theme", next), theme);
    await page.goto(base + "/", { waitUntil: "domcontentloaded", timeout: 20000 });
    const dockSelector = await openDock(page, width);
    const empty = await measure(page, dockSelector);
    if (empty.issues?.length) problems.push({ theme, width, when: "empty", issues: empty.issues });
    if (theme === "dark" && width === 1440) await page.locator(dockSelector).screenshot({ path: shot("pulse-composer-dark-empty") });
    if (theme === "light" && width === 1440) await page.locator(dockSelector).screenshot({ path: shot("pulse-composer-light-empty") });
    if (theme === "dark" && width === 390) await page.locator(".pulse-sheet").screenshot({ path: shot("pulse-composer-mobile") });
    if (theme === "dark" && width === 1440) {
      await page.click("textarea[aria-label='Ask Pulse']");
      await page.fill("textarea[aria-label='Ask Pulse']", "/");
      await page.waitForSelector(".slash-menu");
      const slash = await measure(page, dockSelector);
      if (slash.issues?.length) problems.push({ theme, width, when: "slash", issues: slash.issues });
      await page.locator(dockSelector).screenshot({ path: shot("pulse-composer-slash") });
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const inserted = await page.locator("textarea[aria-label='Ask Pulse']").inputValue();
      if (!inserted.startsWith("Alert me if SOL")) problems.push({ theme, width, when: "keys", issues: ["Slash key inserted " + inserted] });
      await page.fill("textarea[aria-label='Ask Pulse']", "Keep this");
      await page.keyboard.press("Shift+Enter");
      const multiline = await page.locator("textarea[aria-label='Ask Pulse']").inputValue();
      if (!multiline.includes("\n")) problems.push({ theme, width, when: "newline", issues: ["Shift+Enter did not add a line"] });
      if (await page.locator(".pulse-msg").count()) problems.push({ theme, width, when: "newline", issues: ["Shift+Enter sent the message"] });
    }
    if (width === 1440) {
      await page.fill("textarea[aria-label='Ask Pulse']", "Long SOL 5x with $200");
      const armed = await page.locator(".composer-send").isEnabled();
      if (!armed) problems.push({ theme, width, when: "send", issues: ["Send stayed disabled"] });
      await page.keyboard.press("Enter");
      await page.waitForSelector(dockSelector + " .order-card", { timeout: 15000 });
      const thread = await measure(page, dockSelector);
      if (thread.issues?.length) problems.push({ theme, width, when: "thread", issues: thread.issues });
      await page.locator(dockSelector).screenshot({ path: shot(theme === "dark" ? "pulse-composer-dark-thread" : "pulse-composer-light-thread") });
    }
    await page.close();
  }
}

await browser.close();
console.log(JSON.stringify({ problems }, null, 2));
if (problems.length) process.exit(1);
