import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { matchCrossVenue, matchLinkedSolanaAssets, titleSimilarity } from "./crossvenue.ts";
import type { Event } from "./predict.ts";

function fakeEvent(id: string, title: string, yes: number, category = "economics"): Event {
  return {
    id,
    title,
    live: false,
    category,
    league: "",
    logo: null,
    volume: 100_000,
    volume24h: 50_000,
    closes: null,
    starts: null,
    game: false,
    markets: [
      {
        id: id + ":m",
        title,
        open: true,
        yes,
        no: +(1 - yes).toFixed(2),
        sellYes: Math.max(0.01, +(yes - 0.01).toFixed(2)),
        sellNo: Math.max(0.01, +(1 - yes - 0.01).toFixed(2)),
        closes: null,
        team: null,
        history: null,
      },
    ],
  };
}

describe("crossvenue prediction engine", () => {
  it("matches overlapping Polymarket and Kalshi events and computes spread & arb edge", () => {
    const poly = [
      fakeEvent("POLY-1", "Will the Federal Reserve cut interest rates in December?", 0.64),
      fakeEvent("POLY-2", "Will Solana hit $300 before end of year?", 0.35, "crypto"),
    ];
    const kalshi = [
      fakeEvent("KXFED-1", "Fed rate cut December meeting?", 0.59),
      fakeEvent("KXNVDA-1", "Will NVIDIA beat Q4 earnings?", 0.72, "tech"),
    ];
    // Manually ensure arbitrage test with skewed NO price
    kalshi[0].markets[0].no = 0.33; // 0.64 (poly yes) + 0.33 (kalshi no) = 0.97 -> 3% gross arb

    const { poly: pe, kalshi: ke } = matchCrossVenue(poly, kalshi);
    assert.ok(pe[0].counterpart, "Fed event should match across venues");
    assert.equal(pe[0].counterpart!.provider, "kalshi");
    assert.equal(pe[0].counterpart!.spreadCents, 5);
    assert.equal(pe[0].counterpart!.cheaperYes, "kalshi");
    assert.equal(pe[0].counterpart!.arbEdgePct, 5);
    assert.equal(pe[1].counterpart, null);
    assert.ok(ke[0].counterpart);
    assert.equal(ke[0].counterpart!.provider, "polymarket");
  });

  it("maps events to correlated Solana tokenized stocks & crypto", () => {
    assert.deepEqual(matchLinkedSolanaAssets("Will NVIDIA release Blackwell Ultra?", "tech"), ["NVDA", "QQQ", "SOL"]);
    assert.deepEqual(matchLinkedSolanaAssets("FOMC interest rate cut in March", "economics"), ["SPY", "QQQ", "BTC", "SOL"]);
    assert.deepEqual(matchLinkedSolanaAssets("Solana TVL above $20B", "crypto"), ["SOL", "JLP", "JITOSOL", "BTC"]);
  });

  it("scores entity-normalized titles cleanly", () => {
    assert.ok(titleSimilarity("Bitcoin above $100k", "BTC price above $100k") >= 0.5);
    assert.equal(titleSimilarity("Super Bowl winner", "Fed CPI print"), 0);
  });
});
