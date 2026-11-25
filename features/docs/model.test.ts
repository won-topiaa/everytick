import { test } from "node:test";
import assert from "node:assert/strict";
import { DOCS } from "./content.ts";
import { PERP_FEE_BPS, SWAP_FEE_BPS, pctOf } from "../fees/model.ts";
import { findPage, hrefOf, inline, linksIn, neighbours, pagesOf, searchDocs } from "./model.ts";

test("every page has an address of its own, a lead and something to read; section ids do not repeat on a page", () => {
  const pages = pagesOf(DOCS), slugs = pages.map((p) => p.slug);
  assert.equal(new Set(slugs).size, slugs.length);
  assert.equal(slugs[0], "");
  for (const p of pages) {
    assert.match(p.slug, /^[a-z0-9-]*$/, p.slug); assert.ok(p.title && p.lead.length > 20, p.slug); assert.ok(p.sections.length > 0, p.slug);
    assert.equal(new Set(p.sections.map((s) => s.id)).size, p.sections.length, p.slug);
    for (const s of p.sections) { assert.match(s.id, /^[a-z0-9-]+$/); assert.ok(s.body.length > 0, p.slug + "#" + s.id); }
  }
});
test("no link inside the docs is broken, and none promises a number for a fee", () => {
  for (const l of linksIn(DOCS)) if (l.href.startsWith("/docs")) assert.ok(findPage(DOCS, l.href.replace(/^\/docs\/?/, "").split("#")[0]), l.from + " → " + l.href);
  // the fees the docs state are the ones the code charges by default: read from one place, never typed twice
  const fees = JSON.stringify(findPage(DOCS, "fees"));
  assert.ok(fees.includes(pctOf(SWAP_FEE_BPS)) && fees.includes(pctOf(PERP_FEE_BPS)));
  assert.deepEqual([...fees.matchAll(/\d+(?:\.\d+)?%/g)].map((m) => m[0]).filter((x) => x !== pctOf(SWAP_FEE_BPS) && x !== pctOf(PERP_FEE_BPS)), []);
});
test("reading order: the page before and after", () => {
  assert.equal(neighbours(DOCS, "").prev, null); assert.equal(neighbours(DOCS, "").next!.slug, "first-steps");
  assert.equal(neighbours(DOCS, "faq").next, null); assert.equal(neighbours(DOCS, "nope").next, null);
  assert.equal(hrefOf(""), "/docs"); assert.equal(hrefOf("perps"), "/docs/perps");
});
test("inline markup: strong, code and links that stay here or are https; anything else is plain text", () => {
  assert.deepEqual(inline("a **b** `c` [d](/docs/x) e"), [{ t: "text", v: "a " }, { t: "strong", v: "b" }, { t: "text", v: " " }, { t: "code", v: "c" }, { t: "text", v: " " }, { t: "link", v: "d", href: "/docs/x" }, { t: "text", v: " e" }]);
  assert.deepEqual(inline("[x](javascript:alert(1))")[0], { t: "text", v: "x" });
  assert.deepEqual(inline("[x](//evil.example)")[0], { t: "text", v: "x" });
  assert.equal(inline("[x](https://x.com/a)")[0].t, "link");
});
test("search finds a page by its title, a section by its title, and text inside one; every word must be there", () => {
  assert.equal(searchDocs(DOCS, "one tap")[0].slug, "tokens");
  assert.equal(searchDocs(DOCS, "custody")[0].slug, "custody");
  assert.ok(searchDocs(DOCS, "reduce-only").some((h) => h.slug === "perps"));
  assert.deepEqual(searchDocs(DOCS, "zzzz qqqq"), []); assert.deepEqual(searchDocs(DOCS, "  "), []);
});
