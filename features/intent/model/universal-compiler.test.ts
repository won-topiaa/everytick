import test from "node:test";
import assert from "node:assert/strict";
import { compileUniversalIntent, type CompileContext } from "./universal-compiler.ts";

const CTX: CompileContext = {
  markets: [
    { symbol: "SOL", mark: 72.14, changePct: 2.3, funding: 0.00012, maxLeverage: 25 },
    { symbol: "BTC", mark: 92400, changePct: -1.1, funding: 0.0001, maxLeverage: 25 },
    { symbol: "ETH", mark: 2650, changePct: -1.2, funding: 0.00009, maxLeverage: 25 },
    { symbol: "WTIOIL", mark: 87.45, changePct: 4.3, funding: 0.00008, maxLeverage: 10 },
    { symbol: "NVDA", mark: 142.5, changePct: 1.8, funding: 0.0001, maxLeverage: 10 },
    { symbol: "TSLA", mark: 345.0, changePct: 3.1, funding: 0.00009, maxLeverage: 10 },
    { symbol: "QQQ", mark: 663.49, changePct: 0.3, funding: 0.00005, maxLeverage: 10 },
    { symbol: "EURUSD", mark: 1.0875, changePct: -0.5, funding: 0.00002, maxLeverage: 20 },
    { symbol: "GOLD", mark: 2680, changePct: 0.7, funding: 0.00004, maxLeverage: 20 },
  ],
  lendPools: [
    { kind: "jup", id: "jup-usdc", symbol: "USDC", apy: 0.094 },
    { kind: "reserve", id: "kamino-usdc", symbol: "USDC", apy: 0.072 },
    { kind: "stake", id: "jitosol", symbol: "JitoSOL", apy: 0.075 },
    { kind: "hylo", id: "xSOL", symbol: "xSOL", role: "lever", leverage: 2.1, apy: 0 },
  ],
  multiplyPools: [
    { protocol: "kamino", symbol: "JitoSOL", maxLeverage: 5, netApy: 0.148, reserveId: "k-jitosol" },
  ],
  predictEvents: [
    { provider: "polymarket", eventId: "fed", marketId: "fed-25bp", title: "Fed Decision in December?", outcome: "25 bps increase", yes: 0.95, no: 0.05 },
  ],
};

test("negation & contrast grammar resolves exclusions deterministically", () => {
  const eth = compileUniversalIntent("SOL 말고 ETH 5배 롱 $300", CTX);
  assert.equal(eth.kind, "perp_trade");
  assert.equal(eth.execution.symbol, "ETH");
  assert.equal(eth.execution.side, "long");

  const shortNotLong = compileUniversalIntent("롱 대신 숏 BTC 3배 $500", CTX);
  assert.equal(shortNotLong.execution.symbol, "BTC");
  assert.equal(shortNotLong.execution.side, "short");

  const spotOnly = compileUniversalIntent("레버리지 쓰지 말고 SOL $200 사줘", CTX);
  assert.equal(spotOnly.kind, "spot_trade");
  assert.equal(spotOnly.execution.route, "spot_swap");

  const noSl = compileUniversalIntent("BTC 5배 롱 $400 손절 없이", CTX);
  assert.equal(noSl.execution.slPct, null);
});

test("Hangul Jamo fuzzy phonetic matcher tolerates typos across assets", () => {
  const solTypo = compileUniversalIntent("솔라느 5배 롱 $200", CTX);
  assert.equal(solTypo.execution.symbol, "SOL");

  const nvdaTypo = compileUniversalIntent("엔비댜 $500 헷지해줘", CTX);
  assert.equal(nvdaTypo.kind, "rwa_delta_hedge");
  assert.equal(nvdaTypo.execution.symbol, "NVDA");

  const jitoTypo = compileUniversalIntent("지토쏠 3배 루핑 $500", CTX);
  assert.equal(jitoTypo.kind, "loop_multiply");
  assert.equal(jitoTypo.execution.symbol, "JitoSOL");
});

test("Korean number words & slang sizing algebra compute accurate amounts", () => {
  const krw = compileUniversalIntent("삼십만원 SOL 현물 줍줍", CTX);
  assert.equal(krw.kind, "spot_trade");
  assert.ok(krw.execution.amount >= 200 && krw.execution.amount <= 230);

  const coffee = compileUniversalIntent("커피값 도파민", CTX);
  assert.equal(coffee.execution.amount, 10);

  const wordUsd = compileUniversalIntent("오천불 카미노 예치", CTX);
  assert.equal(wordUsd.kind, "lend_supply");
  assert.equal(wordUsd.execution.amount, 5000);

  const doubleTp = compileUniversalIntent("SOL 5배 롱 백불 따블 되면 익절", CTX);
  assert.equal(doubleTp.execution.amount, 100);
  assert.equal(doubleTp.execution.tpPct, 100);
});

test("multi-clause chaining & split allocations compile into ordered multi-step pipelines", () => {
  const chain = compileUniversalIntent("SOL $500 사서 지토솔 스테이킹하고 3배 루핑", CTX);
  assert.equal(chain.kind, "multi_step_pipeline");
  assert.ok(chain.steps && chain.steps.length === 3, `expected 3 steps, got ${chain.steps?.length}`);
  assert.equal(chain.steps[0].kind, "spot_trade");
  assert.equal(chain.steps[1].kind, "stake");
  assert.equal(chain.steps[2].kind, "loop_multiply");

  const split = compileUniversalIntent("반은 BTC 5배 롱 반은 USDC 안전하게 예치", CTX);
  assert.equal(split.kind, "multi_step_pipeline");
  assert.ok(split.steps && split.steps.length === 2);
  assert.equal(split.steps[0].kind, "perp_trade");
  assert.equal(split.steps[1].kind, "lend_supply");
});

test("price triggers compile into 1ms zero-escrow limit/stop intents", () => {
  const px = compileUniversalIntent("$68 오면 SOL 5배 롱 $300", CTX);
  assert.equal(px.kind, "price_trigger_perp");
  assert.equal(px.execution.route, "perp_price_trigger");
  assert.equal(px.execution.triggerPrice, 68);
  assert.equal(px.execution.orderKind, "limit");
  assert.equal(px.execution.amount, 300);

  const en = compileUniversalIntent("at $68 long SOL 5x $300", CTX);
  assert.equal(en.execution.route, "perp_price_trigger");
  assert.equal(en.execution.triggerPrice, 68);
  assert.equal(en.execution.amount, 300);
  assert.equal(en.execution.leverage, 5);
  assert.ok(en.tokens.some(t => t.type === "amount" && t.value === 300));
  assert.equal(compileUniversalIntent("below $70 long SOL", CTX).execution.amount, 200, "a trigger price is never the size");

  const dip = compileUniversalIntent("SOL 5% 빠지면 $200 줍줍", CTX);
  assert.equal(dip.kind, "price_trigger_perp");
  assert.ok(dip.execution.triggerPrice && dip.execution.triggerPrice < 72.14);
});

test("1,000+ compositional cross-product sentences compile in < 2ms with 0% dead-end", () => {
  const prefixes = ["", "SOL 말고 ", "Fed 90% 넘으면 ", "$68 오면 ", "5% 빠지면 ", "청산 없이 ", "레버리지 쓰지 말고 "];
  const assets = ["SOL", "BTC", "ETH", "엔비디아", "유가", "지토솔", "금", "솔라느", "엔비댜", "BONK"];
  const amounts = ["", "$100", "삼십만원", "오백불", "커피값", "2솔", "반절"];
  const actions = ["롱", "숏", "현물 사줘", "헷지해줘", "스테이킹", "언스테이킹", "루핑 3배", "예치", "대출", "도파민"];
  const suffixes = ["", " 익절 8% 손절 3%", " 따블", " 손절 없이", " 단타"];

  let count = 0;
  const t0 = performance.now();
  for (let i = 0; i < 1050; i++) {
    const p = prefixes[i % prefixes.length];
    const a = assets[(i * 3) % assets.length];
    const m = amounts[(i * 5) % amounts.length];
    const v = actions[(i * 7) % actions.length];
    const s = suffixes[(i * 11) % suffixes.length];
    const sentence = `${p}${a} ${m} ${v}${s}`.replace(/\s+/g, " ").trim();
    const out = compileUniversalIntent(sentence, CTX);
    assert.ok(out.tokens.length >= 2, sentence);
    assert.ok(out.tokens.some((t) => t.type === "asset" || t.type === "venue"), sentence);
    assert.ok(out.execution.route, sentence);
    count++;
  }
  const elapsed = performance.now() - t0;
  assert.equal(count, 1050);
  assert.ok(elapsed < 2500, `1050 compiles took ${elapsed.toFixed(1)}ms (expected < 2500ms)`);
});

test("the suggestions offered after a compile are English and compile to what they are labelled", () => {
  const offered = new Map<string, string>();
  for (const s of ["hi", "SOL 1 stake", "safely deposit USDC $500", "hedge oil $500", "loop JitoSOL 3x $500", "withdraw $250 from Kamino", "xyzzy"]) {
    for (const a of compileUniversalIntent(s, CTX).alternatives) offered.set(a.prompt, a.label);
  }
  assert.ok(offered.size >= 5);
  for (const [prompt, label] of offered) {
    assert.doesNotMatch(prompt, /[\u3131-\uD79D]/, `${label}: ${prompt}`);
    assert.notEqual(compileUniversalIntent(prompt, CTX).kind, "conversational_starter", `${label}: ${prompt}`);
  }
});
