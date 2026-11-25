import test from "node:test";
import assert from "node:assert/strict";
import { assetKind, assetPanels, newsQuery, type AssetFacts } from "./assetkind.ts";

const none: AssetFacts = { isSol: false, perp: null, issuer: null, underlying: null, category: null, name: null, launchpad: null, options: null };
// the assets the screens were specified for, with the facts our own routes give for them
const nvdax: AssetFacts = { ...none, issuer: "xStocks", underlying: "NVDA", category: "RWA", name: "NVIDIA xStock", options: "NVDA" };
const anthropic: AssetFacts = { ...none, perp: "ANTHROPIC", issuer: "PreStocks", category: "RWA", name: "Anthropic PreStocks" };
const sol: AssetFacts = { ...none, isSol: true, perp: "SOL", category: "Solana", name: "Solana", options: "SOL" };
const jup: AssetFacts = { ...none, perp: "JUP", category: "DeFi", name: "Jupiter" };
const fartcoin: AssetFacts = { ...none, perp: "FARTCOIN", category: "Memes", name: "Fartcoin", launchpad: "pump.fun" };
const fresh: AssetFacts = { ...none, launchpad: "pump.fun" };

test("the kind comes from reviewed facts", () => {
  assert.deepEqual([nvdax, anthropic, sol, jup, fartcoin, fresh, none].map(assetKind), ["share", "preipo", "crypto", "crypto", "meme-perp", "meme", "meme"]);
  // a token calling itself NVDA with no reviewed issuer is a memecoin to the screen
  assert.equal(assetKind({ ...none, name: null, launchpad: "pump.fun" }), "meme");
});

test("each kind's panels, in its order, without those that cannot have data", () => {
  assert.deepEqual(assetPanels(nvdax), ["about", "options", "pools", "large", "holders", "lp"]);
  assert.deepEqual(assetPanels(anthropic), ["about", "pools", "large", "holders", "lp", "whales"]);
  assert.deepEqual(assetPanels(sol), ["options", "whales", "pools", "large", "lp", "about"], "no holders list for SOL itself");
  assert.deepEqual(assetPanels(jup), ["whales", "pools", "large", "lp", "about", "holders"], "no option chain: no options panel");
  // a launch leads with its own three questions: is it safe, who is behind it, who is trading it now
  assert.deepEqual(assetPanels(fartcoin), ["risk", "holders", "intel", "activity", "pools", "large", "whales", "lp", "about"]);
  assert.deepEqual(assetPanels(fresh), ["risk", "holders", "intel", "activity", "pools", "large", "lp", "about"]);
  // facts not known yet (the reviewed list unread): the memecoin screen, which every token can fill
  assert.deepEqual(assetPanels(none), ["risk", "holders", "intel", "activity", "pools", "large", "lp", "about"]);
  // a share, a private company's token and a major never get a memecoin's audit
  for (const f of [nvdax, anthropic, sol, jup]) assert.ok(!assetPanels(f).some((k) => k === "risk" || k === "intel" || k === "activity"));
});

test("news is searched only for something a search can be about", () => {
  assert.equal(newsQuery(nvdax), "NVDA");
  assert.equal(newsQuery(anthropic), "ANTHROPIC");
  assert.equal(newsQuery({ ...anthropic, perp: null }), "Anthropic");
  assert.equal(newsQuery({ ...none, issuer: "xStocks", name: "Tesla xStock" }), "Tesla");
  assert.equal(newsQuery({ ...none, issuer: "PreStocks", name: "PreStocks" }), "PreStocks", "nothing left after the issuer's word: the name as it is");
  assert.equal(newsQuery(sol), "SOL");
  assert.equal(newsQuery({ ...none, name: "Jupiter" }), "Jupiter", "reviewed, no perp: its name");
  assert.equal(newsQuery(fresh), null);
  assert.equal(newsQuery(none), null);
});
