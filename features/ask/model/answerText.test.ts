import { test } from "node:test";
import assert from "node:assert/strict";
import { AnswerText, cleanAnswerText, supportFilingClaims, type Evidence } from "./answerText.ts";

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

const fwp: Evidence = { sec: true, text: "japanfwp_06042026 https://www.sec.gov/Archives/edgar/data/1181412/000162828026041013/japanfwp_06042026.htm June 4, 2026" };

test("a filing type and date the search results do not show are narrowed to an SEC filing (live 10-Q vs June FWP mismatch)", () => {
  assert.equal(supportFilingClaims("2026-10-22에 제출된 10-Q에서도 이 프로젝트가 성장 전략의 하나로 언급되었습니다.", fwp),
    "SEC 공시에서도 이 프로젝트가 성장 전략의 하나로 언급되었습니다.");
  assert.equal(supportFilingClaims("SpaceX SEC 10-Q 보고서에 언급됩니다(2026-10-22).", fwp), "SpaceX SEC 공시에 언급됩니다.");
  assert.equal(supportFilingClaims("The 10-Q filed on October 22, 2026 lists Terafab as a growth initiative.", fwp),
    "An SEC filing lists Terafab as a growth initiative.");
  assert.equal(supportFilingClaims("SpaceX's 10-Q mentions Terafab.", fwp), "SpaceX's SEC filing mentions Terafab.");
  assert.equal(supportFilingClaims("Terafab appears in a 10-Q.", { sec: false, text: "Bloomberg: SpaceX Terafab plan" }), "Terafab appears in a filing.");
});

test("a filing type or date the search results do show is kept, and unrelated dates are untouched", () => {
  const drs: Evidence = { sec: true, text: "Space Exploration Technologies - DRS https://www.sec.gov/x.htm June 4, 2026" };
  assert.equal(supportFilingClaims("2026년 6월 4일 제출된 DRS에서 Terafab을 언급했습니다.", drs), "2026년 6월 4일 제출된 DRS에서 Terafab을 언급했습니다.");
  assert.equal(supportFilingClaims("The DRS filed on June 4, 2026 mentions Terafab.", drs), "The DRS filed on June 4, 2026 mentions Terafab.");
  assert.equal(supportFilingClaims("2026-10-22에 제출된 DRS에서 언급했습니다.", drs), "DRS에서 언급했습니다.");
  assert.equal(supportFilingClaims("SpaceX는 2026년 3월 Tesla와 Terafab을 발표했습니다.", drs), "SpaceX는 2026년 3월 Tesla와 Terafab을 발표했습니다.");
});

test("a generic past-document caveat is removed unless risk was asked or a source states it; chart caveats stay", () => {
  for (const sentence of [
    "이는 과거 서류의 내용이며 프로젝트의 향후 성과를 보장하지 않습니다.",
    "공시된 계획이 앞으로의 성과를 보장하지는 않습니다.",
    "These are past filings and do not guarantee future results.",
  ]) {
    const output = new AnswerText();
    assert.equal((output.push("관련 있습니다. " + sentence) + output.finish()).trim(), "관련 있습니다.", sentence);
  }
  const asked = "이는 과거 서류의 내용이며 프로젝트의 향후 성과를 보장하지 않습니다.";
  assert.equal(cleanAnswerText(asked, false, true), asked);
  for (const kept of ["SpaceX는 위험 요인으로 Terafab이 향후 목표를 달성한다는 보장이 없다고 밝혔습니다.", "과거 패턴이 미래 수익을 보장하지는 않습니다."])
    assert.equal(cleanAnswerText(kept), kept);
});

test("a 'this information is based on SEC filings' lead is dropped but the uncertainty after it is kept", () => {
  const output = new AnswerText(true);
  assert.equal(output.push("Intel도 합류했습니다. 다만 이 정보는 SpaceX가 제출한 SEC 서류에 근거한 것이며, 프로젝트의 구체적인 일정이나 비용은 확인되지 않았습니다.") + output.finish(),
    "Intel도 합류했습니다. 프로젝트의 구체적인 일정이나 비용은 확인되지 않았습니다.");
  assert.equal(cleanAnswerText(" 이 내용은 SEC 공시에 근거한 것입니다."), "");
  assert.equal(cleanAnswerText("This information is based on SEC filings, and the timeline is unconfirmed."), "The timeline is unconfirmed.");
});

test("real-model variants: an on-screen headline reference is dropped but a sourced 'plans, not current output' scope note stays", () => {
  const scope = "- 다만 이는 SEC 자료에 기재된 계획과 목표이며, 현재의 생산 성과나 일정을 보여주는 것은 아닙니다.";
  const output = new AnswerText(true);
  const answer = output.push("관련이 있습니다. 화면의 SpaceX 토큰과 연결된 헤드라인에서도 SEC 공시가 Terafab을 성장 이니셔티브로 언급했습니다.\n\n- Intel도 2026년 4월 합류했습니다.\n" + scope) + output.finish();
  assert.equal(answer, "관련이 있습니다.\n\n- Intel도 2026년 4월 합류했습니다.\n" + scope);
  const english = "These are plans in the filing and do not show current output.";
  assert.equal(cleanAnswerText(english), english);
  assert.equal(cleanAnswerText("이는 SEC 자료의 계획이며 프로젝트의 향후 성과를 보장하지 않습니다."), "");
});
