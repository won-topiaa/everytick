import test from "node:test";
import assert from "node:assert/strict";
import { compileUniversalIntent, type CompileContext } from "./universal-compiler.ts";

const CTX: CompileContext = {
  markets: [
    { symbol: "SOL", mark: 72.14, changePct: 2.3, funding: 0.00012, maxLeverage: 25 },
    { symbol: "BTC", mark: 92400, changePct: -1.1, funding: 0.0001, maxLeverage: 25 },
    { symbol: "OIL", mark: 87.45, changePct: 4.3, funding: 0.00008, maxLeverage: 10 },
    { symbol: "NVDA", mark: 142.5, changePct: 1.8, funding: 0.0001, maxLeverage: 10 },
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

test("even '안녕' or gibberish compiles deterministically with inline logos and executable route (0% dead-end)", () => {
  for (const input of ["안녕", "hi", "ㅋㅋㅋ", "", "아무거나 랜덤 텍스트"]) {
    const out = compileUniversalIntent(input, CTX);
    assert.ok(out.tokens.length >= 3, input);
    assert.ok(out.tokens.some((t) => t.type === "asset" && t.logo.startsWith("/")), input);
    assert.ok(out.execution.amount > 0, input);
    assert.ok(out.compileMs < 50, input);
  }
});

test("compiles prediction probability trigger -> Phoenix 1ms Perp execution + Limit TP/SL", () => {
  const out = compileUniversalIntent("Fed 90% 넘으면 BTC 숏 $500 익절 5% 손절 2%", CTX);
  assert.equal(out.kind, "event_trigger_perp");
  assert.equal(out.execution.route, "perp_event_trigger");
  assert.equal(out.execution.symbol, "BTC");
  assert.equal(out.execution.side, "short");
  assert.equal(out.execution.amount, 500);
  assert.equal(out.execution.tpPct, 5);
  assert.equal(out.execution.slPct, 2);
  assert.equal(out.execution.eventCondition?.operator, "gte");
  assert.equal(out.execution.eventCondition?.thresholdProb, 0.9);
});

test("compiles RWA Oil/NVDA/FX delta-neutral hedges for Busan RWA & institutional use", () => {
  const oil = compileUniversalIntent("유가 $500 헷지해줘", CTX);
  assert.equal(oil.kind, "rwa_delta_hedge");
  assert.equal(oil.execution.symbol, "OIL");
  assert.equal(oil.execution.side, "short");
  assert.equal(oil.execution.leverage, 1);

  const nvda = compileUniversalIntent("엔비디아 $1000 델타중립", CTX);
  assert.equal(nvda.kind, "rwa_delta_hedge");
  assert.equal(nvda.execution.symbol, "NVDA");
  assert.equal(nvda.execution.amount, 1000);
});

test("compiles 1-TX flash-loan looping, unwind, liquid staking, unstaking, lending, borrowing, and xSOL", () => {
  const loop = compileUniversalIntent("JitoSOL 3배 루핑 $500", CTX);
  assert.equal(loop.kind, "loop_multiply");
  assert.equal(loop.execution.route, "multiply_open");
  assert.equal(loop.execution.leverage, 3);
  assert.equal(loop.execution.amount, 500);

  const unwind = compileUniversalIntent("JitoSOL 루핑 청산", CTX);
  assert.equal(unwind.kind, "unwind_loop");
  assert.equal(unwind.execution.route, "multiply_close");

  const stake = compileUniversalIntent("SOL 2개 지토솔 스테이킹", CTX);
  assert.equal(stake.kind, "stake");
  assert.equal(stake.execution.lendKind, "stake");
  assert.equal(stake.execution.lendAction, "deposit");
  assert.equal(stake.execution.amount, 2);

  const unstake = compileUniversalIntent("지토솔 1.5개 언스테이킹", CTX);
  assert.equal(unstake.kind, "unstake");
  assert.equal(unstake.execution.lendAction, "withdraw");

  const lend = compileUniversalIntent("USDC $1000 안전하게 예치", CTX);
  assert.equal(lend.kind, "lend_supply");
  assert.equal(lend.execution.lendId, "jup-usdc");

  const borrow = compileUniversalIntent("USDC $200 대출", CTX);
  assert.equal(borrow.kind, "lend_borrow");
  assert.equal(borrow.execution.lendAction, "borrow");

  const xsol = compileUniversalIntent("청산 없는 SOL 2배 롱 $500", CTX);
  assert.equal(xsol.kind, "no_liq_leverage");
  assert.equal(xsol.execution.lendKind, "hylo");

  const sweep = compileUniversalIntent("피닉스 잔고 지갑으로 빼줘 $300", CTX);
  assert.equal(sweep.kind, "sweep_unify");
  assert.equal(sweep.execution.route, "sweep_margin");
});
