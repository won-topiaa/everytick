import assert from "node:assert/strict";
import test from "node:test";
import { bytesToBase64Fast, diffMids, quantizeQuoteNotional } from "./eventsource-pool.ts";

test("diffMids preserves exact array and object identity when mids are unchanged", () => {
  const sol = { symbol: "SOL", mid: 190.25, mark: 190.3 };
  const btc = { symbol: "BTC", mid: 95000, mark: 95010 };
  const rows = [sol, btc];

  const same = diffMids(rows, { SOL: 190.25, BTC: 95000 });
  assert.equal(same, rows, "array reference stays identical when no mid moved");

  const updated = diffMids(rows, { SOL: 190.5, BTC: 95000 });
  assert.notEqual(updated, rows);
  assert.notEqual(updated[0], sol);
  assert.equal(updated[0].mid, 190.5);
  assert.equal(updated[0].mark, 190.3);
  assert.equal(updated[1], btc, "unchanged market keeps exact object reference");
});

test("diffMids backfills null mark from mid once without churning later frames", () => {
  const fresh = [{ symbol: "ETH", mid: null as number | null, mark: null as number | null }];
  const first = diffMids(fresh, { ETH: 3200 });
  assert.equal(first[0].mid, 3200);
  assert.equal(first[0].mark, 3200);
  const second = diffMids(first, { ETH: 3200 });
  assert.equal(second, first);
});

test("quantizeQuoteNotional absorbs sub-0.2% mark jitter while reacting to real size changes", () => {
  assert.equal(quantizeQuoteNotional(null), 0);
  assert.equal(quantizeQuoteNotional(0), 0);
  // 10 SOL as mark ticks $190.00 -> $190.12 (+0.06%): stays in the exact same bucket
  const q1 = quantizeQuoteNotional(1900.0);
  const q2 = quantizeQuoteNotional(1901.2);
  assert.equal(q1, q2);
  // Real size change (e.g. 10 SOL -> 10.2 SOL, +2%): moves bucket immediately
  const q3 = quantizeQuoteNotional(1938.0);
  assert.notEqual(q1, q3);
});

test("bytesToBase64Fast matches Buffer base64 across small and multi-chunk payloads", () => {
  const small = Uint8Array.from([0, 1, 2, 253, 254, 255]);
  assert.equal(bytesToBase64Fast(small), Buffer.from(small).toString("base64"));

  const large = new Uint8Array(20_000);
  for (let i = 0; i < large.length; i++) large[i] = (i * 31 + 7) & 0xff;
  assert.equal(bytesToBase64Fast(large), Buffer.from(large).toString("base64"));
});
