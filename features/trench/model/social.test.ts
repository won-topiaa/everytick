import test from "node:test";
import assert from "node:assert/strict";
import { buildXCalloutFeed, extractTopSmartWallets, isValidSolanaAddress, parseXUrl } from "./social.ts";
import { normalizePulseToken } from "./trench.ts";

test("parseXUrl extracts real @handle and status-post flag from x.com URLs", () => {
  assert.deepEqual(parseXUrl("https://x.com/riskbetsdev/status/2128399867579859302"), {
    handle: "@riskbetsdev",
    url: "https://x.com/riskbetsdev/status/2128399867579859302",
    isStatusPost: true,
  });
  assert.deepEqual(parseXUrl("https://x.com/QuantusNetwork"), {
    handle: "@QuantusNetwork",
    url: "https://x.com/QuantusNetwork",
    isStatusPost: false,
  });
  assert.equal(parseXUrl("https://t.me/notx"), null);
});

test("buildXCalloutFeed prioritizes watched @handles and real tweet-linked tokens", () => {
  const a1 = normalizePulseToken({
    mint: "Mint111111111111111111111111111111111111111",
    symbol: "QTC",
    name: "Quantus",
    vol1h: 200_000,
    socials: { twitter: "https://x.com/QuantusNetwork" },
  });
  const a2 = normalizePulseToken({
    mint: "Mint222222222222222222222222222222222222222",
    symbol: "EPEP",
    name: "Epep",
    vol1h: 40_000,
    socials: { twitter: "https://x.com/riskbetsdev/status/2128399867579859302" },
  });
  const feed = buildXCalloutFeed([a1, a2], ["@riskbetsdev"]);
  assert.equal(feed.length, 2);
  assert.equal(feed[0].symbol, "EPEP");
  assert.equal(feed[0].isStatusPost, true);
  assert.equal(feed[1].symbol, "QTC");
});

test("extractTopSmartWallets validates real Solana addresses and ranks by notional", () => {
  const w1 = "CQLwztiu7jwGEaEa4WRWaCFcmmVrST7NopPEb1KmmQ1f";
  const w2 = "Cjr2nd4GBE9FPFR1c3Gjexj3jLLEsqhM2gEMrrahGRxK";
  assert.equal(isValidSolanaAddress(w1), true);
  assert.equal(isValidSolanaAddress("bad"), false);
  const top = extractTopSmartWallets({
    positions: [
      { trader: w1, short: "CQLw…mQ1f", notional: 7_400_000, pnl: 56_000 },
      { trader: w2, short: "Cjr2…GRxK", notional: 7_200_000, pnl: -12_000 },
    ],
  });
  assert.equal(top.length, 2);
  assert.equal(top[0].address, w1);
  assert.equal(top[0].tag, "Smart Money");
  assert.equal(top[1].tag, "Whale");
});
