import { test } from "node:test";
import assert from "node:assert/strict";
import { BARE, MISSION, languageLine, languageOf, routeOf, systemFor, type Task } from "./harness.ts";
import { READ_SYSTEM } from "./read.ts";
import { REVIEW_SYSTEM } from "../../os/model/review.ts";

const TASKS: Task[] = ["ask", "market", "token", "review"];

test("there is one harness: every task's system text is the mission, then that task", () => {
  for (const t of TASKS) {
    const s = systemFor(t);
    assert.ok(s.startsWith(MISSION), t);
    assert.match(s.slice(MISSION.length), /^\n\nThis task: /, t);
  }
  assert.equal(new Set(TASKS.map((t) => systemFor(t))).size, TASKS.length);
  assert.equal(READ_SYSTEM, systemFor("market"));
  assert.equal(REVIEW_SYSTEM, systemFor("review"));
});

test("the mission says the three kinds of work and what holds for all of them", () => {
  assert.match(MISSION, /help this trader make money and keep it/);
  assert.match(MISSION, /Tokens\. Judge a token's risk/);
  assert.match(MISSION, /Anything else the trader asks/);
  assert.match(MISSION, /Never promise a result/);
  assert.match(MISSION, /never place, sign or send/);
  assert.match(MISSION, /감마 플립/);
});

test("what a task needs to know now comes after its rules", () => {
  const s = systemFor("ask", "  Markets on Everytick now (2):\nCrypto: SOL, BTC  ");
  assert.ok(s.endsWith("Markets on Everytick now (2):\nCrypto: SOL, BTC"));
  assert.match(s, /get_token_risk/);
});

test("a greeting goes to the plain model, which is told nothing of the mission", () => {
  for (const t of ["안녕", "안녕하세요!", "hi", "Hello!!", "thanks", "고마워 ㅋㅋ", "who are you?", "누구야", "ㅎㅇ", "gm", "ok"]) assert.equal(routeOf(t, ["SOL", "BTC"]), "chat", t);
  assert.ok(!BARE.includes("make money"));
  assert.ok(BARE.length < 400);
});

test("anything that could be work goes to the harness", () => {
  for (const t of ["안녕 SOL 어때", "hi, price of btc?", "SOL", "sol 롱 어때", "is BONK safe", "이 토큰 위험해?", "what is funding", "thanks, now long 2 sol", "hello ".repeat(10), "", "오늘 뭐가 움직여", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "hey sol"]) assert.equal(routeOf(t, ["SOL", "BTC"]), "ask", JSON.stringify(t));
});

test("the language of a message is told from its letters and said to the model", () => {
  assert.equal(languageOf("SOL 롱 어때?"), "Korean");
  assert.equal(languageOf("ㅎㅇ"), "Korean");
  assert.equal(languageOf("SOLはどう?"), "Japanese");
  assert.equal(languageOf("现在怎么样"), "Chinese");
  assert.equal(languageOf("should I long SOL?"), null);
  assert.equal(languageLine("BONK 위험해?"), "The trader's message is in Korean: write your whole answer in Korean.");
  assert.equal(languageLine("is BONK safe"), "");
});

test("a side is named only when figures agree, and the proving level is on the right side of the price", () => {
  assert.match(MISSION, /only when at least two separate figures point the same way/);
  assert.match(MISSION, /proves a long wrong is below the price/);
  assert.match(systemFor("market"), /Exactly three sentences/);
});
