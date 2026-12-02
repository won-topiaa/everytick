import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { ACCOUNT, MENU, OLD_PAGES, TOOLS, landingOf, menuFor, toolView } from "./sitemap.ts";

const route = (href: string) => existsSync(new URL("../app" + href.split("?")[0] + "/page.tsx", import.meta.url));

test("core entries in main menu, and every one leads to a page that exists", () => {
  assert.deepEqual(MENU.map((m) => m.label), ["Trade", "Predict", "Portfolio"]);
  for (const m of MENU) assert.ok(route(m.href), m.href);
  for (const t of TOOLS) assert.ok(route(t.href), t.href);
  for (const a of ACCOUNT) assert.ok(route(a.href), a.href);
});

test("a page lights one entry at most", () => {
  const seen = new Map<string, string>();
  for (const m of MENU) for (const p of m.pages) { assert.equal(seen.get(p), undefined, p + " is in two entries"); seen.set(p, m.key); }
  assert.equal(menuFor("trade"), "perps"); assert.equal(menuFor("predict"), "predict");
  assert.equal(menuFor("account"), "portfolio"); assert.equal(menuFor("tokens"), null); assert.equal(menuFor("stocks"), null); assert.equal(menuFor("earn"), null); assert.equal(menuFor("home"), null); assert.equal(menuFor("points"), null);
});

test("every page key a route passes to the frame is known to the menu or is deliberately outside it", () => {
  const outside = new Set(["home", "points", "referral", "alerts", "alpha", "tokens", "token", "stocks", "earn"]);
  const client = readFileSync(new URL("../features/terminal/Client.tsx", import.meta.url), "utf8");
  const views = [...client.matchAll(/view === "([a-z]+)"/g)].map((m) => m[1]);
  assert.ok(views.length >= 6);
  for (const v of views) assert.ok(menuFor(v) || outside.has(v), v + " belongs to no menu entry");
});

test("no entry leads to the old terminal: its tools are blocks and sheets of the one screen", () => {
  for (const x of [...MENU, ...TOOLS, ...ACCOUNT]) assert.ok(!x.href.startsWith("/trade"), x.href);
  assert.equal(OLD_PAGES["/tokens"], "/os?board=spot");
  assert.equal(OLD_PAGES["/stocks"], "/os?board=stocks");
  assert.equal(OLD_PAGES["/earn"], "/os?board=earn");
  assert.equal(TOOLS.find((t) => t.label === "Maker")!.href, "/os?add=maker");
  assert.equal(toolView("earn"), "earn"); assert.equal(toolView("nonsense"), null); assert.equal(toolView(null), null);
});

test("every page the site had lives on the one screen, and every entry leads there", () => {
  for (const x of [...MENU, ...TOOLS, ...ACCOUNT]) assert.ok(x.href === "/os" || x.href.startsWith("/os?"), x.label + " " + x.href);
  for (const [from, to] of Object.entries(OLD_PAGES)) { assert.ok(route(from), from + " still answers"); assert.ok(to.startsWith("/os?"), to); assert.ok(landingOf(from), from); }
});
test("a link is read as what it asks of the terminal; a link elsewhere is left alone", () => {
  assert.deepEqual(landingOf("/points"), { board: "points" }); assert.deepEqual(landingOf("/referral/"), { board: "points" });
  assert.deepEqual(landingOf("/markets"), { add: "markets" }); assert.deepEqual(landingOf("/os?add=maker"), { add: "maker" });
  assert.deepEqual(landingOf("/os?market=NVDA"), { market: "NVDA" }); assert.deepEqual(landingOf("/os?token=abc"), { token: "abc" });
  assert.deepEqual(landingOf("/t/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"), { token: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" });
  assert.deepEqual(landingOf("/os?board=earn#staking"), { board: "earn", section: "staking" });
  assert.deepEqual(landingOf("/earn#staking"), { board: "earn", section: "staking" });
  assert.deepEqual(landingOf("/os?board=spot#staking"), { board: "spot" });
  for (const no of ["/os", "/", "/r/abc", "https://x.com/a", "//evil.example/points", "/constructor", "", null]) assert.equal(landingOf(no), null, String(no));
});

test("an in-terminal share link keeps its ticker and its instrument", () => {
  assert.deepEqual(landingOf("/os?board=stocks&market=nvda"), { board:"stocks", market:"NVDA" });
  assert.deepEqual(landingOf("/os?market=BRK.B&board=stocks"), { board:"stocks", market:"BRK.B" });
  assert.deepEqual(landingOf("/os?market=NVDA"), {market:"NVDA"});
});
