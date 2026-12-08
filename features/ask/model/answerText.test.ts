import { test } from "node:test";
import assert from "node:assert/strict";
import { AnswerText, cleanAnswerText } from "./answerText.ts";

test("the observed Korean provenance disclaimer is removed, but the filing date is retained", () => {
  const output = new AnswerText();
  const answer = output.push("관련 있습니다. SEC 공시에도 언급됩니다(DATA 기준 2026-10-22). 이 내용은 차트 ")
    + output.push("데이터가 아닌 뉴스와 공시에 근거한 것이며, 과거 보도와 현재 상황이 다를 수 있습니다.")
    + output.finish();
  assert.equal(answer.trim(), "관련 있습니다. SEC 공시에도 언급됩니다(2026-10-22).");
});

test("English provenance disclaimers and permission offers never reach the client across any chunk boundary", () => {
  const text = "SpaceX is involved. This is unrelated to DATA. Would you like me to search for more?";
  for (let split = 0; split <= text.length; split++) {
    const output = new AnswerText();
    const answer = output.push(text.slice(0, split)) + output.push(text.slice(split)) + output.finish();
    assert.equal(answer.trim(), "SpaceX is involved.", `split ${split}`);
  }
});

test("the price/news relevance disclaimer is removed even with decimal figures or a line break", () => {
  const disclaimer = "차트 가격(SPCXx 최근가 $102, +2.00%)은 이 뉴스와 직접 연결되는 정보가 아니며, 이 뉴스가 가격 움직임의 원인이라고 말할 수는 없습니다.";
  for (const text of [disclaimer, "이 내용은 차트 데이터가\n아닌 뉴스와 공시에 근거한 것입니다."]) {
    for (let split = 0; split <= text.length; split++) {
      const output = new AnswerText();
      const answer = output.push("관련 있습니다. " + text.slice(0, split)) + output.push(text.slice(split)) + output.finish();
      assert.equal(answer.trim(), "관련 있습니다.", `split ${split}`);
    }
  }
});

test("company-only replies omit unrequested chart commentary without stripping genuine causal caveats from mixed questions", () => {
  for (const sentence of [
    "다만 이 내용은 공시상의 계획이며, 차트 가격 움직임과의 직접적 연관은 확인되지 않습니다.",
    "차트 가격은 DATA 기준 시가 $100.00, 현재가 $102.00, 변동률 +2.00%입니다.",
    "과거 공시 내용이며 미래 성과를 보장하지 않습니다.",
    "화면의 headline인 2026-10-22 10-Q 공시도 Terafab을 언급합니다(SEC 공시 기준, 참고용이며 가격 정보와는 무관합니다).",
  ]) {
    const output = new AnswerText(true);
    assert.equal((output.push("관련 있습니다. " + sentence) + output.finish()).trim(), "관련 있습니다.");
  }
  const caveat = "이 뉴스가 차트 가격 움직임의 원인인지는 확인되지 않았습니다.";
  assert.equal(cleanAnswerText(caveat), caveat);
  assert.equal(cleanAnswerText("프로젝트가 목표를 달성할지는 확인되지 않았습니다.", true), "프로젝트가 목표를 달성할지는 확인되지 않았습니다.");
});

test("genuine uncertainty, legal refusals, chart figures and required past-performance caveats are kept", () => {
  for (const text of [
    "The agreement is unconfirmed.",
    "I cannot advise you to buy or sell.",
    "The chart rose 2.00% to $102.",
    "Past zones do not promise the future.",
    "과거 패턴이 미래 수익을 보장하지는 않습니다.",
    "체결 조건은 공식적으로 확인되지 않았습니다.",
    "이 구간에는 거래량 데이터가 없습니다.",
  ]) {
    const output = new AnswerText();
    assert.equal(output.push(text) + output.finish(), text);
  }
  assert.equal(cleanAnswerText("웹 검색을 해드릴까요?"), "");
  assert.equal(cleanAnswerText("참고로 DATA의 SEC 헤드라인도 이를 언급합니다."), "SEC 헤드라인도 이를 언급합니다.");
});
