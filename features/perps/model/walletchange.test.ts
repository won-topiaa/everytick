import assert from "node:assert/strict";
import { test } from "node:test";
import { walletChange } from "./walletchange.ts";

const ix = (id: string) => ({ programId: { toBase58: () => id } });
const BUDGET = "ComputeBudget111111111111111111111111111111", PHOENIX = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
const built = [ix(BUDGET), ix(BUDGET), ix(PHOENIX), ix(PHOENIX)];

test("what a wallet added or removed, by program; a reorder says the order", () => {
  assert.equal(walletChange(built, [...built, ix(LIGHTHOUSE), ix(LIGHTHOUSE)]), "added Lighthouse (wallet guard) ×2");
  assert.equal(walletChange(built, [ix(BUDGET), ix(PHOENIX), ix(PHOENIX)]), "removed compute budget");
  assert.equal(walletChange(built, [ix("Xyz1234567890"), ...built]), "added Xyz123…");
  assert.equal(walletChange(built, [ix(PHOENIX), ix(BUDGET), ix(BUDGET), ix(PHOENIX)]), "reordered or edited (Phoenix, compute budget, compute budget, Phoenix)");
});
