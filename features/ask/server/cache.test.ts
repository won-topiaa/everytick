import { test } from "node:test";
import assert from "node:assert/strict";
import { AnswerCache, cacheKey } from "./cache.ts";

const base = { ko: true, question: "엔비디아 실적 발표일은?", mint: "M", interval: 3600, lastCandle: 100, headlines: "h1", range: "latest", owner: null as string | null };

test("Ask cache key: same wording ignoring spacing and marks; new candle, headlines, interval, language, period or owner miss", () => {
  assert.equal(cacheKey(base), cacheKey({ ...base, question: "  엔비디아   실적 발표일은 ?? " }));
  for (const d of [{ lastCandle: 160 }, { headlines: "h2" }, { interval: 60 }, { ko: false }, { mint: "N" }, { range: "1-2" }, { owner: "w1" }]) assert.notEqual(cacheKey(base), cacheKey({ ...base, ...d }));
});

test("Ask cache: answers live five minutes", () => {
  const c = new AnswerCache(), k = cacheKey(base), v = { text: "a", note: null, sources: [] };
  c.put(k, v, 0);
  assert.deepEqual(c.get(k, 299_000), v);
  assert.equal(c.get(k, 300_000), null);
});
