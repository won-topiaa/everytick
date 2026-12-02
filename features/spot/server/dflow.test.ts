import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeDflowRoutePlan, type DflowRawLeg } from "./dflow.ts";

describe("DFlow route normalization", () => {
  it("maps DFlow JIT and DEX legs into canonical RouteLeg shape", () => {
    const raw: DflowRawLeg[] = [
      {
        venue: "DFlow JIT Router",
        marketKey: "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH",
        inputMint: "So11111111111111111111111111111111111111112",
        outputMint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
        inAmount: "100000000",
        outAmount: "7329490",
      },
      {
        venue: "Byreal",
        marketKey: "23XoPQqGw9WMsLoqTu8HMzJLD6RnXsufbKyWPLJywsCT",
        inputMint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
        outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        inAmount: "7329437",
        outAmount: "7323758",
      },
    ];
    const out = normalizeDflowRoutePlan(raw);
    assert.equal(out.length, 2);
    assert.equal(out[0].swapInfo.label, "DFlow JIT Router");
    assert.equal(out[0].swapInfo.ammKey, "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH");
    assert.equal(out[1].swapInfo.label, "Byreal");
    assert.equal(out[1].percent, 100);
  });

  it("handles empty or undefined routePlan safely", () => {
    assert.deepEqual(normalizeDflowRoutePlan(undefined), []);
    assert.deepEqual(normalizeDflowRoutePlan([]), []);
  });
});
