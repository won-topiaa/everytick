import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cgApiRequest, cgOnchainRequest, cgProEnabled } from "./coingecko.ts";

describe("coingecko pro routing", () => {
  it("routes markets and onchain OHLCV to pro-api.coingecko.com with x-cg-pro-api-key when key is set", () => {
    const env = { COINGECKO_PRO_API_KEY: "CG-test-key" } as unknown as NodeJS.ProcessEnv;
    assert.equal(cgProEnabled(env), true);

    const m = cgApiRequest("/coins/markets?vs_currency=usd&symbols=sol,btc", env);
    assert.equal(m.pro, true);
    assert.equal(m.url, "https://pro-api.coingecko.com/api/v3/coins/markets?vs_currency=usd&symbols=sol,btc");
    assert.equal(m.headers["x-cg-pro-api-key"], "CG-test-key");

    const o = cgOnchainRequest("/networks/solana/tokens/abc/pools?page=1", env);
    assert.equal(o.pro, true);
    assert.equal(o.url, "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/abc/pools?page=1");
    assert.equal(o.headers["x-cg-pro-api-key"], "CG-test-key");
  });

  it("falls back cleanly to public endpoints when no key is present", () => {
    const env = {} as NodeJS.ProcessEnv;
    assert.equal(cgProEnabled(env), false);

    const m = cgApiRequest("/coins/markets?vs_currency=usd", env);
    assert.equal(m.pro, false);
    assert.equal(m.url, "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd");
    assert.equal(m.headers["x-cg-pro-api-key"], undefined);

    const o = cgOnchainRequest("/networks/solana/pools/p1/ohlcv/minute", env);
    assert.equal(o.pro, false);
    assert.equal(o.url, "https://api.geckoterminal.com/api/v2/networks/solana/pools/p1/ohlcv/minute");
  });
});
