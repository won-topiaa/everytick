import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { KNOWN_TOKENS, POPULAR_SWAP_TOKENS, fallbackTokenIconSrc, knownTokenMeta, resolveTokenIconSrc } from "./known-tokens.ts";

test("every known token localIcon exists in public/", () => {
  for (const meta of Object.values(KNOWN_TOKENS)) {
    if (!meta.localIcon) continue;
    const diskPath = new URL("../public" + meta.localIcon, import.meta.url);
    assert.equal(existsSync(diskPath), true, `${meta.symbol} missing ${meta.localIcon}`);
  }
});

test("resolveTokenIconSrc prefers bundled /logos assets and falls back to /api/tokens/icon/<mint>", () => {
  assert.equal(resolveTokenIconSrc("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", null), "/logos/usdc.svg");
  assert.equal(resolveTokenIconSrc("Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", null), "/logos/usdt.svg");
  assert.equal(resolveTokenIconSrc("So11111111111111111111111111111111111111112", null), "/logos/sol.svg");
  assert.equal(
    resolveTokenIconSrc("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", null),
    "/api/tokens/icon/DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  );
  assert.equal(
    fallbackTokenIconSrc("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"),
    "https://dd.dexscreener.com/ds-data/tokens/solana/DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263.png",
  );
  assert.equal(knownTokenMeta("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")?.decimals, 6);
  assert.ok(POPULAR_SWAP_TOKENS.length >= 6);
});
