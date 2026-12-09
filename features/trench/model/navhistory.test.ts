import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTerminalHref,
  parseTerminalRoute,
  parseTerminalTab,
  readHistoryStep,
  sameTerminalRoute,
} from "./navhistory.ts";

const MINT_A = "srfmZPrbDkk9ZYvA6a9PTnzcJ7zXBnundX1PF8FT1ma";

test("parseTerminalTab maps aliases and defaults to trenches", () => {
  assert.equal(parseTerminalTab(null), "trenches");
  assert.equal(parseTerminalTab(""), "trenches");
  assert.equal(parseTerminalTab("trenches"), "trenches");
  assert.equal(parseTerminalTab("explore"), "explore");
  assert.equal(parseTerminalTab("spot"), "explore");
  assert.equal(parseTerminalTab("home"), "explore");
  assert.equal(parseTerminalTab("stocks"), "stocks");
  assert.equal(parseTerminalTab("wallets"), "wallets");
  assert.equal(parseTerminalTab("monitor"), "wallets");
  assert.equal(parseTerminalTab("callouts"), "callouts");
  assert.equal(parseTerminalTab("portfolio"), "portfolio");
});

test("parseTerminalRoute preserves both tab and token mint", () => {
  assert.deepEqual(parseTerminalRoute(""), { tab: "trenches", token: null });
  assert.deepEqual(parseTerminalRoute("?board=spot"), { tab: "explore", token: null });
  assert.deepEqual(parseTerminalRoute(`?tab=explore&token=${MINT_A}`), { tab: "explore", token: MINT_A });
  assert.deepEqual(parseTerminalRoute("?tab=stocks&token=short"), { tab: "stocks", token: null, unavailable: "Invalid token mint" });
});

test("buildTerminalHref keeps tab when opening token and removes legacy board param", () => {
  assert.equal(buildTerminalHref("/os", "", { tab: "trenches", token: null }), "/os");
  assert.equal(buildTerminalHref("/os", "?board=spot", { tab: "explore", token: null }), "/os?tab=explore");
  assert.equal(
    buildTerminalHref("/os", "?tab=explore", { tab: "explore", token: MINT_A }),
    `/os?tab=explore&token=${MINT_A}`,
  );
  assert.equal(
    buildTerminalHref("/os", `?tab=explore&token=${MINT_A}`, { tab: "explore", token: null }),
    "/os?tab=explore",
  );
  assert.equal(
    buildTerminalHref("/os", `?token=${MINT_A}`, { tab: "trenches", token: null }),
    "/os",
  );
});

test("sameTerminalRoute and readHistoryStep work deterministically", () => {
  assert.equal(sameTerminalRoute({ tab: "explore", token: null }, { tab: "explore", token: null }), true);
  assert.equal(sameTerminalRoute({ tab: "explore", token: MINT_A }, { tab: "explore", token: null }), false);
  assert.equal(readHistoryStep(null), 0);
  assert.equal(readHistoryStep({ __etStep: 3 }), 3);
  assert.equal(readHistoryStep({ __etStep: -1 }), 0);
});

test("legacy destinations survive first entry and are cleared only by a new navigation", () => {
  for (const [search, label] of [
    ["?board=earn", /earn/i], ["?market=NVDA", /NVDA/], ["?board=stocks&market=BRK.B", /BRK\.B/],
    ["?add=markets", /markets/i], ["?tab=unknown", /unknown/], ["?venue=gmx:ETH", /gmx:ETH/], ["?ws=serialized", /workspace/i],
  ] as const) {
    const route = parseTerminalRoute(search);
    assert.match(route.unavailable ?? "", label, search);
    assert.equal(route.token, null);
    const href = buildTerminalHref("/os", search, route);
    assert.deepEqual(parseTerminalRoute(href.split("?")[1] || ""), route, href);
    const exit = { tab: "trenches", token: null } as const;
    assert.equal(sameTerminalRoute(route, exit), false);
    assert.equal(buildTerminalHref("/os", search + "&ref=abc", exit), "/os?ref=abc");
  }
});

test("the trade spot alias preserves the exact token and canonicalizes to its mint URL", () => {
  const search = `?spot=${MINT_A}`;
  const route = parseTerminalRoute(search);
  assert.deepEqual(route, {tab:"trenches", token:MINT_A});
  assert.equal(buildTerminalHref("/os", search, route), `/os?token=${MINT_A}`);
});
