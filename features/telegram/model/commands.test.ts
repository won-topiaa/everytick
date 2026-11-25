import { test } from "node:test";
import assert from "node:assert/strict";
import { readCommand, priceText, usdText } from "./commands.ts";
import { dueRules, ruleProblem, ruleWords, type Rule } from "./rules.ts";

test("trades read as plans: buy with SOL, sell a percent, a perp in dollars, a close", () => {
  assert.deepEqual(readCommand("/buy wif 0.5"), { kind: "buy", token: "WIF", sol: 0.5 });
  assert.deepEqual(readCommand("/buy EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm 1"), { kind: "buy", token: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", sol: 1 });
  assert.deepEqual(readCommand("/sell WIF 50%"), { kind: "sell", token: "WIF", percent: 50 });
  assert.deepEqual(readCommand("/long sol $1,000"), { kind: "perp", side: "long", symbol: "SOL", usd: 1000 });
  assert.deepEqual(readCommand("/short BTC 2.5k"), { kind: "perp", side: "short", symbol: "BTC", usd: 2500 });
  assert.deepEqual(readCommand("/close sol"), { kind: "close", symbol: "SOL" });
  assert.deepEqual(readCommand("/price@everytick_bot eth"), { kind: "price", symbol: "ETH" });
});
test("a command that cannot be read says how to write it, and nothing is planned", () => {
  for (const t of ["/buy WIF", "/buy WIF -1", "/sell WIF 150%", "/long SOL 0", "/alert SOL 80", "/when SOL < 65 buy 100", "/price", "/delete x"]) {
    const p = readCommand(t);
    assert.equal(p.kind, "problem", t);
  }
  assert.equal(readCommand("hello").kind, "unknown");
  assert.equal(readCommand("/frobnicate").kind, "unknown");
});
test("rules: an alert and a prepared order, written with or without spaces around the sign", () => {
  assert.deepEqual(readCommand("/alert SOL>80"), { kind: "alert", symbol: "SOL", dir: "above", price: 80 });
  assert.deepEqual(readCommand("/alert btc below 60000"), { kind: "alert", symbol: "BTC", dir: "below", price: 60000 });
  assert.deepEqual(readCommand("/when SOL < 65 long 100"), { kind: "when", symbol: "SOL", dir: "below", price: 65, side: "long", usd: 100 });
  assert.deepEqual(readCommand("/start link_abc-123"), { kind: "start", payload: "link_abc-123" });
});

const rule = (id: string, symbol: string, dir: "above" | "below", price: number, order = false): Rule => ({ id, chat: 1, symbol, dir, price, created: 0, action: order ? { kind: "order", side: "long", usd: 100 } : { kind: "alert" } });
test("a rule is refused when the market is unknown, already crossed, a repeat, or one too many", () => {
  assert.match(ruleProblem([], "XYZ", "above", 1, null, false)!, /no XYZ market/);
  assert.match(ruleProblem([], "SOL", "above", 70, 72, true)!, /already above/);
  assert.match(ruleProblem([rule("a", "SOL", "above", 80)], "SOL", "above", 80, 72, true)!, /already have/);
  assert.match(ruleProblem(Array.from({ length: 20 }, (_, i) => rule(String(i), "SOL", "above", 100 + i)), "SOL", "above", 90, 72, true)!, /20 rules/);
  assert.equal(ruleProblem([], "SOL", "above", 80, 72, true), null);
});
test("rules fire once the mark crosses, and say what they do", () => {
  const rs = [rule("a", "SOL", "above", 80), rule("b", "SOL", "below", 65, true), rule("c", "BTC", "above", 1)];
  const d = dueRules(rs, (s) => (s === "SOL" ? 64.5 : null));
  assert.deepEqual(d.hit.map((h) => h.rule.id), ["b"]);
  assert.deepEqual(d.left.map((r) => r.id), ["a", "c"]);
  assert.equal(ruleWords(rs[0]), "SOL above $80: a message");
  assert.equal(ruleWords(rs[1]), "SOL below $65: a $100.00 long ready to sign");
});
test("numbers: prices keep their digits, dollars two decimals", () => {
  assert.equal(priceText(71.234567), "$71.2346");
  assert.equal(priceText(0.0000123), "$0.0000123");
  assert.equal(priceText(95000), "$95,000");
  assert.equal(usdText(-12.5), "−$12.50");
});
