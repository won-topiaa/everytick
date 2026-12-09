import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { ACCOUNT, MENU, OLD_PAGES, SEARCH_PAGES, TOOLS, landingOf, menuFor, toolView } from "./sitemap.ts";
import { parseTerminalRoute } from "../features/trench/model/navhistory.ts";

const route = (href: string) => existsSync(new URL("../app" + href.split("?")[0] + "/page.tsx", import.meta.url));

// Resolves a redirect with Next's own matcher, in the order the router applies next.config.mjs rules.
const nextRequire = createRequire(import.meta.url);
const { matchHas, prepareDestination } = nextRequire("next/dist/shared/lib/router/utils/prepare-destination.js");
const { getPathMatch } = nextRequire("next/dist/shared/lib/router/utils/path-match.js");
type RedirectRule = { source: string; destination: string; has?: unknown[]; missing?: unknown[] };
async function redirectOf(href: string): Promise<string | null> {
  const { default: config } = await import(new URL("../next.config.mjs", import.meta.url).href);
  const url = new URL(href, "https://everytick.xyz");
  const query = Object.fromEntries(url.searchParams);
  for (const rule of (await config.redirects()) as RedirectRule[]) {
    const params = getPathMatch(rule.source, { removeUnnamedParams: true, strict: true })(url.pathname);
    const has = params && matchHas({ headers: { host: url.host } }, query, rule.has, rule.missing);
    if (!has) continue;
    const { parsedDestination } = prepareDestination({ appendParamsToQuery: false, destination: rule.destination, params: { ...params, ...has }, query });
    const search = new URLSearchParams(parsedDestination.query).toString();
    return parsedDestination.pathname + (search ? "?" + search : "");
  }
  return null;
}

test("old /trade links keep the redirects deploy/everytick-verify.sh requires and land explicitly", async () => {
  const mint = "So11111111111111111111111111111111111111112";
  const cases: [string, string, ReturnType<typeof parseTerminalRoute>][] = [
    ["/trade?tab=maker", "add=maker", { tab: "trenches", token: null, unavailable: "Tool: maker" }],
    ["/trade?market=SOL", "market=SOL", { tab: "trenches", token: null, unavailable: "Perpetual market: SOL" }],
    ["/trade?spot=" + mint, "token=" + mint, { tab: "trenches", token: mint }],
    ["/trade?tab=stocks", "tab=stocks", { tab: "stocks", token: null }],
    ["/trade", "", { tab: "trenches", token: null }],
  ];
  for (const [from, expected, landing] of cases) {
    const to = await redirectOf(from);
    assert.ok(to !== null && to.startsWith("/os"), `${from} -> ${to}`);
    assert.ok(to.includes(expected), `${from} -> ${to} must include ${expected}`);
    assert.deepEqual(parseTerminalRoute(to.split("?")[1] || ""), landing, from);
  }
});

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
