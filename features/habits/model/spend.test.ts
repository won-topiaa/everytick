import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SPEND_HABITS, projectHabitJourney, summarizeHabitStreak } from "./spend.ts";

describe("consumer spend-to-own model", () => {
  it("projects multi-year compounding with and without 0.xyz yield boost", () => {
    const base = projectHabitJourney(10, 9, 0, [1, 5]);
    const boosted = projectHabitJourney(10, 9, 4, [1, 5]);
    assert.equal(base.length, 2);
    assert.ok(base[0].contributedUsd >= 3600 && base[0].contributedUsd <= 3700);
    assert.ok(base[1].projectedUsd > base[1].contributedUsd);
    assert.ok(boosted[1].projectedUsd > base[1].projectedUsd);
  });

  it("tracks consecutive daily UTC streaks accurately", () => {
    const day = 86_400_000;
    const now = 20_000 * day + 3600_000;
    const res = summarizeHabitStreak(
      [
        { at: now, habitId: "coffee-spy", symbol: "SPY", usd: 6 },
        { at: now - day, habitId: "ai-nvda", symbol: "NVDA", usd: 20 },
        { at: now - 2 * day, habitId: "coffee-spy", symbol: "SPY", usd: 6 },
        { at: now - 5 * day, habitId: "coffee-spy", symbol: "SPY", usd: 6 },
      ],
      now,
    );
    assert.equal(res.streakDays, 3);
    assert.equal(res.totalInvestedUsd, 38);
    assert.equal(res.count, 4);
    assert.equal(res.tier, "First Brick");
  });

  it("exposes curated everyday habits mapped to Solana tokenized assets", () => {
    assert.ok(SPEND_HABITS.some((h) => h.spotSymbol === "SPYx"));
    assert.ok(SPEND_HABITS.some((h) => h.spotSymbol === "NVDAx"));
  });
});
