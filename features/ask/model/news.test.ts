import { test } from "node:test";
import assert from "node:assert/strict";
import { marketNewsQuestion } from "./news.ts";

test("news, reports and rumours about any market subject count as news questions", () => {
  for (const q of [
    "비트코인이 해킹 당했다는 논란이 있던데?",
    "Is it true Bitcoin got hacked?",
    "Any news on Coinbase being sued?",
    "서클 관련 기사 있어?",
    "이더리움 거래소 털렸다는 소문 사실이야?",
    "What's the rumor about Binance?",
    "Was there an exploit on Solana today?",
  ]) assert.equal(marketNewsQuestion(q), true, q);
});

test("questions about the chart, the company or the market's hours stay chart questions", () => {
  for (const q of [
    "What happened in this chart period?",
    "이 기간에 무슨 일이 있었나요?",
    "Is the US market open? How far is this from NVDA?",
    "How do dividends work here?",
    "What does NVIDIA do?",
    "Where are the support zones?",
    "RSI가 뭐야?",
    "Why did it drop yesterday?",
    "차트가 내려가던데 왜 그래?",
  ]) assert.equal(marketNewsQuestion(q), false, q);
});
