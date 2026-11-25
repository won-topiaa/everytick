import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ISSUERS, base58, readStockMint, underlyingOf } from "./mint2022.ts";

const load = (m: string) => { const j = JSON.parse(readFileSync(new URL("./fixtures/" + m + ".json", import.meta.url), "utf8")); return readStockMint(m, Buffer.from(j.data, "base64"))!; };

test("an xStock reads as itself: name, ticker, authority, decimals, multiplier, not paused", () => {
  const m = load("Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh");
  assert.equal(m.name, "NVIDIA xStock"); assert.equal(m.symbol, "NVDAx");
  assert.equal(m.mintAuthority, ISSUERS[0].authority);
  assert.equal(m.decimals, 8);
  assert.ok(m.multiplier > 1 && m.multiplier < 1.01, String(m.multiplier));
  assert.equal(m.paused, false);
  assert.deepEqual(underlyingOf(m, ISSUERS[0]), { ticker: "NVDA", company: "NVIDIA" });
  assert.equal(underlyingOf(m, ISSUERS[1]), null);
});

test("an Ondo share reads the same way", () => {
  const m = load("gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo");
  assert.equal(m.symbol, "NVDAon"); assert.equal(m.decimals, 9);
  assert.equal(m.mintAuthority, ISSUERS[1].authority);
  assert.deepEqual(underlyingOf(m, ISSUERS[1]), { ticker: "NVDA", company: "NVIDIA" });
});

test("base58 and a non-mint", () => {
  assert.equal(base58(new Uint8Array([0, 0, 1])), "112");
  assert.equal(readStockMint("x", new Uint8Array(82)), null);
});
