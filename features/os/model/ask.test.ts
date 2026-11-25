import test from "node:test";
import assert from "node:assert/strict";
import { inWords, propose } from "./ask.ts";

const S = ["SOL", "BTC", "ETH", "NVDA", "HYPE"];

test("blocks are added by the names people use, with the market when one is named", () => {
  assert.deepEqual(propose("add a liquidation map for SOL", S), { do: "add", block: "liq", symbol: "SOL" });
  assert.deepEqual(propose("show me BTC whales", S), { do: "add", block: "whales", symbol: "BTC" });
  assert.deepEqual(propose("add news", S), { do: "add", block: "news" });
  assert.deepEqual(propose("I want the CPI calendar", S), { do: "add", block: "releases" });
  assert.deepEqual(propose("add order book for nvda", S), { do: "add", block: "book", symbol: "NVDA" });
  assert.deepEqual(propose("open a wallet block", S), { do: "add", block: "wallet" });
  assert.deepEqual(propose("청산맵 추가해줘 ETH", S), { do: "add", block: "liq", symbol: "ETH" });
  assert.deepEqual(propose("뉴스 보여줘", S), { do: "add", block: "news" });
  // a symbol inside another word is not that market
  assert.deepEqual(propose("add a note about resolve", S), { do: "add", block: "note" });
});

test("blocks are removed", () => {
  assert.deepEqual(propose("remove the whales block", S), { do: "remove", block: "whales" });
  assert.deepEqual(propose("hide funding", S), { do: "remove", block: "funding" });
  assert.deepEqual(propose("고래 빼줘", S), { do: "remove", block: "whales" });
});

test("venues: first, off, on", () => {
  assert.deepEqual(propose("put GMX first", S), { do: "venue-first", venue: "gmx" });
  assert.deepEqual(propose("prefer jupiter perps", S), { do: "venue-first", venue: "jupiter" });
  assert.deepEqual(propose("turn off Phoenix", S), { do: "venue-off", venue: "phoenix" });
  assert.deepEqual(propose("turn phoenix on", S), { do: "venue-on", venue: "phoenix" });
  assert.deepEqual(propose("GMX 먼저", S), { do: "venue-first", venue: "gmx" });
  assert.deepEqual(propose("피닉스 꺼줘", S), { do: "venue-off", venue: "phoenix" });
});

test("appearance", () => {
  assert.deepEqual(propose("switch to day mode", S), { do: "look", look: "day" });
  assert.deepEqual(propose("dark theme", S), { do: "look", look: "night" });
  assert.deepEqual(propose("밝은 테마로 바꿔", S), { do: "look", look: "day" });
});

test("a question about markets is not a change to the terminal", () => {
  for (const q of ["why is SOL down today?", "what is the funding on BTC", "where do longs get liquidated on ETH?", "is there news on NVDA?", "what happened on the day CPI came out", "", "long 2 SOL at market", "how deep is the book"]) assert.equal(propose(q, S), null, q);
});

test("a proposal is said in words before anything changes", () => {
  const title = (k: string) => ({ liq: "Liquidation map", whales: "Whales" } as Record<string, string>)[k] || k, venue = (id: string) => ({ gmx: "GMX-Solana", phoenix: "Phoenix" } as Record<string, string>)[id] || id;
  assert.equal(inWords({ do: "add", block: "liq", symbol: "SOL" }, title, venue), "Add a Liquidation map block for SOL to this board.");
  assert.equal(inWords({ do: "remove", block: "whales" }, title, venue), "Remove the Whales block from this board.");
  assert.equal(inWords({ do: "venue-first", venue: "gmx" }, title, venue), "Put GMX-Solana first: orders open there when it lists the market.");
  assert.equal(inWords({ do: "venue-off", venue: "phoenix" }, title, venue), "Turn Phoenix off: no order goes there until you turn it on.");
  assert.equal(inWords({ do: "look", look: "day" }, title, venue), "Switch to the day appearance.");
});

test("a goal becomes a new board, said block by block before it is made", () => {
  assert.deepEqual(propose("set up a board for scalping SOL", S), { do: "board", name: "SOL scalp", blocks: ["chart", "book", "order", "positions", "signals"], symbol: "SOL", shape: "trade" });
  assert.deepEqual(propose("make me a whale board", S), { do: "board", name: "Whales", blocks: ["whales", "liq", "signals", "wallet", "chart"] });
  assert.deepEqual(propose("BTC 옵션 보드 만들어줘", S), { do: "board", name: "BTC options", blocks: ["chart", "options", "signals", "liq", "order"], symbol: "BTC" });
  assert.deepEqual(propose("매크로 화면 세팅해줘", S)?.do, "board");
  // a goal word without asking for a board is not a board
  assert.equal(propose("is scalping SOL a good idea?", S), null);
  assert.deepEqual(propose("add signals for ETH", S), { do: "add", block: "signals", symbol: "ETH" });
  assert.deepEqual(propose("add options levels for BTC", S), { do: "add", block: "options", symbol: "BTC" });
  const title = (k: string) => k, venue = (id: string) => id;
  assert.equal(inWords({ do: "board", name: "SOL scalp", blocks: ["chart", "book"], symbol: "SOL" }, title, venue), 'Make a new board "SOL scalp" on SOL: chart, book. Your other boards stay as they are.');
});

test("a market's name alone, or a mint address, is where the trader wants to go", () => {
  const syms = ["SOL", "BTC", "NVDA", "HYPE"];
  assert.deepEqual(propose("nvda", syms), { do: "go", symbol: "NVDA" });
  assert.deepEqual(propose("open HYPE", syms), { do: "go", symbol: "HYPE" });
  assert.deepEqual(propose("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", syms), { do: "token", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" });
  assert.equal(propose("is SOL going up?", syms), null, "a question about a market goes to the agent");
  assert.deepEqual(propose("add a chart for SOL", syms), { do: "add", block: "chart", symbol: "SOL" });
});

test("what were pages are asked for as blocks, and their words do not take a neighbour's", () => {
  const block = (t: string) => { const p = propose(t, ["SOL", "BTC"]); return p && "block" in p ? p.block : null; };
  assert.equal(block("add price alerts"), "alerts"); assert.equal(block("포인트 보여줘"), "points");
  assert.equal(block("add earn"), "earn"); assert.equal(block("show all markets"), "markets"); assert.equal(block("add referral"), "referral");
  assert.notEqual(block("add earnings calendar"), "earn");
});

test("a wallet is asked for by the word and an address, or by the name the trader gave it; a bare address is still a token", () => {
  const A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", tags = [{ address: A, name: "Big fish" }, { address: A, name: "SOL" }];
  assert.deepEqual(propose("wallet " + A, S), { do: "wallet", address: A });
  assert.deepEqual(propose("지갑 " + A, S), { do: "wallet", address: A });
  assert.deepEqual(propose("big fish", S, tags), { do: "wallet", address: A, name: "Big fish" });
  assert.deepEqual(propose("wallet big fish", S, tags), { do: "wallet", address: A, name: "Big fish" });
  assert.deepEqual(propose(A, S, tags), { do: "token", mint: A });
  assert.deepEqual(propose("SOL", S, tags), { do: "go", symbol: "SOL" });   // a market's name stays a market
  assert.match(inWords({ do: "wallet", address: A, name: "Big fish" }, (k) => k, (v) => v), /Big fish/);
});
