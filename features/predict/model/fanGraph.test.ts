import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatLiveScore, parseEmbedUrl, recommendForFan, summarizeOpenRisk } from "./fanGraph.ts";
import type { DeskEvent } from "./crossvenue.ts";
import type { Holding } from "./predict.ts";

function ev(id: string, title: string, league = "", live = false, category = "sports"): DeskEvent {
  return {
    id,
    provider: "polymarket",
    title,
    live,
    category,
    league,
    logo: null,
    volume: 100_000,
    volume24h: 25_000,
    closes: null,
    starts: null,
    game: false,
    markets: [{ id: id + ":m", title, open: true, yes: 0.55, no: 0.45, sellYes: 0.54, sellNo: 0.44, closes: null, team: null, history: null }],
    counterpart: null,
    linkedSymbols: ["SOL"],
  };
}

describe("Kyle Samani Watch-Party fanGraph engine", () => {
  it("recommends connected markets matching fan positions and watched leagues first", () => {
    const watched = ev("1", "Arsenal vs Chelsea", "EPL", true);
    const titleFuture = ev("2", "Will Arsenal win the EPL title?", "EPL", false);
    const sameLeague = ev("3", "Liverpool vs Man City", "EPL", true);
    const unrelated = ev("4", "Oscar Best Picture", "Awards", false, "culture");

    const holding: Holding = {
      id: "pos1",
      title: "Arsenal vs Chelsea",
      side: "Yes",
      contracts: 100,
      cost: 50,
      avg: 0.5,
      mark: 0.62,
      value: 62,
      payout: 100,
      pnl: 12,
      claimable: false,
      tradable: true,
    };

    const recs = recommendForFan([watched, unrelated, sameLeague, titleFuture], new Set(["polymarket:1"]), [holding], 4);
    assert.equal(recs[0].event.id, "2");
    assert.ok(recs[0].reason.includes("ARSENAL"));
    assert.equal(recs[1].event.id, "3");
  });

  it("safely converts only YouTube and Twitch URLs into trusted embed URLs", () => {
    assert.equal(
      parseEmbedUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&mute=1",
    );
    assert.equal(
      parseEmbedUrl("https://youtu.be/dQw4w9WgXcQ"),
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&mute=1",
    );
    assert.equal(
      parseEmbedUrl("https://twitch.tv/esl_cs", "everytick.xyz"),
      "https://player.twitch.tv/?channel=esl_cs&parent=everytick.xyz&muted=true",
    );
    assert.equal(parseEmbedUrl("javascript:alert(1)"), null);
    assert.equal(parseEmbedUrl("https://evil.example/frame"), null);
  });

  it("summarizes portfolio-wide live exposure across multiple open games", () => {
    const s = summarizeOpenRisk([
      { id: "a", title: "A", side: "Yes", contracts: 100, cost: 50, avg: 0.5, mark: 0.7, value: 70, payout: 100, pnl: 20, claimable: false, tradable: true },
      { id: "b", title: "B", side: "No", contracts: 50, cost: 20, avg: 0.4, mark: 1, value: 50, payout: 50, pnl: 30, claimable: true, tradable: false },
    ]);
    assert.equal(s.count, 2);
    assert.equal(s.atRiskUsd, 70);
    assert.equal(s.maxPayoutUsd, 150);
    assert.equal(s.pnlUsd, 50);
    assert.equal(s.claimableCount, 1);
  });

  it("ignores numeric noise like '100' and formats raw pipe scoreboards cleanly", () => {
    const cs = ev("cs1", "Counter-Strike: Team Falcons vs 100 Thieves (BO3)", "Esports", true);
    const btc = ev("btc1", "What price will Bitcoin hit in 2026? $100k?", "Crypto", false, "crypto");
    const recs = recommendForFan([cs, btc], new Set(["polymarket:cs1"]), [], 4);
    assert.ok(!recs[0].reason.includes("100"));
    assert.equal(formatLiveScore("5-10|1-0|Bo3"), "Series 1-0 · 5-10 (Bo3)");
  });
});
