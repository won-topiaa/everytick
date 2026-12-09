import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { ACCOUNT, MENU, OLD_PAGES, SEARCH_PAGES, TOOLS, landingOf, menuFor, toolView } from "./sitemap.ts";
import { parseTerminalRoute } from "../features/trench/model/navhistory.ts";

const route = (href: string) => existsSync(new URL("../app" + href.split("?")[0] + "/page.tsx", import.meta.url));

test("all advertised destinations open a supported page or Trench tab", () => {
  for (const m of [...MENU, ...TOOLS, ...ACCOUNT, ...SEARCH_PAGES]) {
    assert.ok(route(m.href), m.href);
    if (m.href.startsWith("/os")) assert.equal(parseTerminalRoute(m.href.split("?")[1] || "").unavailable, undefined, m.href);
  }
});

test("a page lights one entry at most", () => {
  const seen = new Map<string, string>();
  for (const m of MENU) for (const p of m.pages) { assert.equal(seen.get(p), undefined, p + " is in two entries"); seen.set(p, m.key); }
  assert.equal(menuFor("trade"), "trenches"); assert.equal(menuFor("predict"), null);
  assert.equal(menuFor("account"), "portfolio"); assert.equal(menuFor("tokens"), "explore"); assert.equal(menuFor("stocks"), "stocks"); assert.equal(menuFor("earn"), null);
});

test("legacy addresses redirect either to their supported tab or to an explicit explanation", () => {
  for (const [from,to] of Object.entries(OLD_PAGES)) {
    assert.ok(route(from), from); assert.ok(route(to), to);
    const r = parseTerminalRoute(to.split("?")[1] || "");
    if (["/tokens","/home","/flow"].includes(from)) assert.equal(r.tab, "explore");
    else if (from === "/stocks") assert.equal(r.tab, "stocks");
    else if (["/account","/positions","/portfolio"].includes(from)) assert.equal(r.tab, "portfolio");
    else assert.ok(r.unavailable, from);
  }
  assert.equal(toolView("earn"), "earn"); assert.equal(toolView("nonsense"), null); assert.equal(toolView(null), null);
});

test("the legacy workspace adapter leaves retired page redirects to the router", () => {
  assert.equal(landingOf("/points"), null); assert.equal(landingOf("/markets"), null);
  assert.deepEqual(landingOf("/tokens"), {board:"spot"}); assert.deepEqual(landingOf("/os?add=maker"), { add: "maker" });
  assert.deepEqual(landingOf("/os?market=NVDA"), { market: "NVDA" }); assert.deepEqual(landingOf("/os?token=abc"), { token: "abc" });
  assert.deepEqual(landingOf("/t/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"), { token: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" });
  assert.deepEqual(landingOf("/os?board=earn#staking"), { board: "earn", section: "staking" });
  assert.equal(landingOf("/earn#staking"), null);
  assert.deepEqual(landingOf("/os?board=spot#staking"), { board: "spot" });
  for (const no of ["/os", "/", "/r/abc", "https://x.com/a", "//evil.example/points", "/constructor", "", null]) assert.equal(landingOf(no), null, String(no));
});

test("an in-terminal share link keeps its ticker and its instrument", () => {
  assert.deepEqual(landingOf("/os?board=stocks&market=nvda"), { board:"stocks", market:"NVDA" });
  assert.deepEqual(landingOf("/os?market=BRK.B&board=stocks"), { board:"stocks", market:"BRK.B" });
  assert.deepEqual(landingOf("/os?market=NVDA"), {market:"NVDA"});
});
