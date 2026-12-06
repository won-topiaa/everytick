import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { earlyPlan, earlyScript } from "./early.ts";

const store = (o: Record<string, string>) => (k: string) => (k in o ? o[k] : null);
const board = (over: Record<string, unknown> = {}) => JSON.stringify({ id: "b1", name: "Trade", links: { a: "ETH", b: "BTC", c: "ETH", d: "HYPE" }, widgets: [{ id: "w1", kind: "chart", link: "a", props: { interval: 900 } }, { id: "w2", kind: "book", link: "a" }], ...over });
const saved = (b = board()) => ({ "os-boards": '["b1","b2"]', "os-board": "b1", "et-ws:b1": b });

test("the previous terminal: the market in the address or the last one, the last timeframe, SOL one minute otherwise", () => {
  assert.deepEqual(earlyPlan("/trade", "", store({})), { look: "night", key: "SOL:60", url: "/api/live/candles?symbol=SOL&interval=60&view=opening", pre: [] });
  assert.equal(earlyPlan("/trade", "?market=NVDA", store({ "et-symbol": "BTC", "et-interval": "3600" })).key, "NVDA:3600");
  assert.equal(earlyPlan("/trade", "", store({ "et-symbol": "BTC", "et-interval": "7" })).key, "BTC:60");
  assert.equal(earlyPlan("/trade", "?market=%3Cscript%3E", store({})).key, null);
});

test("a token page: that token's fifteen-minute candles", () => {
  const mint = "So11111111111111111111111111111111111111112";
  assert.deepEqual(earlyPlan("/t/" + mint, "", store({})), { look: "night", key: "tk:" + mint + ":900", url: "/api/tokens/" + mint + "/candles?interval=900", pre: [] });
  assert.equal(earlyPlan("/t/nope", "", store({})).key, null);
});

test("the terminal, first visit: night, the market list, SOL on five minutes", () => {
  assert.deepEqual(earlyPlan("/os", "", store({})), { look: "night", key: "SOL:300", url: "/api/live/candles?symbol=SOL&interval=300&view=opening", pre: ["/api/live/markets", "/api/live/book?symbol=SOL"] });
});

test("the terminal: the look that was chosen, and the chart of the board that is about to be shown", () => {
  const p = earlyPlan("/os", "", store({ ...saved(), "os-look": "day" }));
  assert.equal(p.look, "day"); assert.equal(p.key, "ETH:900");
  // the board last on screen is gone from the list: the first board is shown
  assert.equal(earlyPlan("/os", "", store({ ...saved(), "os-board": "gone" })).key, "ETH:900");
  // a chart of its own market, not in a group
  assert.equal(earlyPlan("/os", "", store(saved(board({ widgets: [{ id: "w1", kind: "chart", link: null, symbol: "GOLD" }] })))).key, "GOLD:300");
  // a board with no chart: no candles are asked for, the market list still is
  const none = earlyPlan("/os", "", store(saved(board({ widgets: [{ id: "w2", kind: "book", link: "a" }] }))));
  assert.equal(none.key, null); assert.deepEqual(none.pre, ["/api/live/markets"]);
  // a record that does not read as a board is a first visit
  assert.equal(earlyPlan("/os", "", store({ ...saved(), "et-ws:b1": "{" })).key, "SOL:300");
});

test("the terminal, opened on a market: the board moves to it, as the app will", () => {
  assert.equal(earlyPlan("/os", "?market=nvda", store(saved())).key, "NVDA:900");
  // the chart follows another group: it stays on its market
  assert.equal(earlyPlan("/os", "?market=NVDA", store(saved(board({ widgets: [{ id: "w1", kind: "chart", link: "b" }, { id: "w2", kind: "book", link: "a" }] })))).key, "BTC:300");
  // nothing on the board follows group A: the market gets a Trade board, five minutes
  assert.equal(earlyPlan("/os", "?market=NVDA", store(saved(board({ widgets: [{ id: "w1", kind: "chart", link: null, symbol: "GOLD", props: { interval: 60 } }] })))).key, "NVDA:300");
  assert.equal(earlyPlan("/os", "?market=NVDA", store({})).key, "NVDA:300");
  assert.equal(earlyPlan("/os", "?market=%3Cscript%3E", store(saved())).key, "ETH:900");
  // a shared board opens as a copy the head cannot know
  assert.equal(earlyPlan("/os", "?ws=abc", store(saved())).key, null);
});

test("other pages ask for nothing", () => {
  assert.deepEqual(earlyPlan("/tokens", "", store(saved())), { look: "night", key: null, url: null, pre: [] });
  // the landing page and the pages a shared card lands on keep their own look
  for (const path of ["/", "/alpha", "/s/p", "/r/abc"]) assert.deepEqual(earlyPlan(path, "", store(saved())), { look: null, key: null, url: null, pre: [] }, path);
  assert.equal(earlyPlan("/portfolio", "", store({ "os-look": "day" })).look, "day");
});

test("the script for the page head does what the plan says, on a page", async () => {
  const asked: string[] = [];
  const page = (path: string, search: string, items: Record<string, string>) => {
    const root = { dataset: {} as Record<string, string> };
    const sandbox: Record<string, unknown> = {
      location: { pathname: path, search }, URLSearchParams, AbortSignal, Date, JSON, Number, Math, Error, Promise,
      localStorage: { getItem: store(items) }, document: { documentElement: root },
      fetch: (u: string) => { asked.push(u); return Promise.resolve({ ok: true, json: () => Promise.resolve({ from: u }) }); },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(earlyScript(), sandbox);
    return { root, w: sandbox as { __etEarly?: { key: string; p: Promise<unknown> }; __etPre?: Record<string, { p: Promise<unknown> }> } };
  };
  const os = page("/os", "?market=btc", { ...saved(), "os-look": "day" });
  assert.deepEqual(os.root.dataset, { os: "day", theme: "light" });
  assert.equal(os.w.__etEarly!.key, "BTC:900");
  assert.deepEqual(await os.w.__etEarly!.p, { from: "/api/live/candles?symbol=BTC&interval=900&view=opening" });
  assert.deepEqual(await os.w.__etPre!["/api/live/markets"].p, { from: "/api/live/markets" });
  assert.equal(os.w.__etPre!["/api/live/candles?symbol=BTC&interval=900&view=opening"].p, os.w.__etEarly!.p);   // one request, two ways to it
  assert.deepEqual(asked, ["/api/live/candles?symbol=BTC&interval=900&view=opening", "/api/live/markets", "/api/live/book?symbol=BTC"]);
  // a page that asks for nothing is left as it was
  asked.length = 0;
  const other = page("/tokens", "", {});
  assert.deepEqual(other.root.dataset, { os: "night", theme: "dark" }); assert.deepEqual(page("/", "", {}).root.dataset, {}); assert.equal(other.w.__etEarly, undefined); assert.equal(Object.keys(other.w.__etPre || {}).length, 0); assert.deepEqual(asked, []);
  // storage that throws (private mode) is a first visit, not an error
  const sandbox: Record<string, unknown> = { location: { pathname: "/os", search: "" }, URLSearchParams, AbortSignal, Date, JSON, Number, Math, Error, Promise, localStorage: { getItem() { throw new Error("denied"); } }, document: { documentElement: { dataset: {} } }, fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }) };
  sandbox.window = sandbox; vm.runInNewContext(earlyScript(), sandbox);
  assert.equal((sandbox as { __etEarly?: { key: string } }).__etEarly!.key, "SOL:300");
});

test("preload the actual stock, token and weekly feeds without an unrelated order book", () => {
  const s = store(saved(board({ template: "os-stocks" })));
  assert.deepEqual(earlyPlan("/os", "?board=stocks&market=NVDA", s).pre, ["/api/live/markets", "/api/stocks/candles?symbol=NVDA&interval=900"]);
  assert.deepEqual(earlyPlan("/os", "?board=earn", s).pre, ["/api/live/markets"]);
  const mint = "So11111111111111111111111111111111111111112";
  assert.equal(earlyPlan("/os", "?token="+mint, s).url, "/api/tokens/"+mint+"/candles?interval=900");
  assert.equal(earlyPlan("/os", "", store(saved(board({ widgets:[{kind:"chart",link:"a",props:{interval:604800}}] })))).key, "ETH:86400");
});
