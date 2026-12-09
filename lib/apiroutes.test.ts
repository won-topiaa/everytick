import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

/**
 * Routes that nothing in this app calls are not thereby unused: the on-chain book's HTTP API (book, trades,
 * candles, summary, vault, stream, fills, user, liqmap) and the Ticking display feed are called from outside —
 * market makers, keepers, the chart service, the other front end on the same back end. docs/API.md is where they
 * are promised. A route named there must exist, so a tidy-up that goes by "no caller in the app" cannot remove one.
 */
test("every route docs/API.md promises to outside callers exists", () => {
  const doc = readFileSync(new URL("../docs/API.md", import.meta.url), "utf8");
  const named = new Set<string>();
  for (const m of doc.matchAll(/`GET (\/api\/[a-z0-9/{},-]+)/g)) {
    const path = m[1];
    const braces = path.match(/^(.*)\{([^}]+)\}$/);          // /api/v1/display/trades/{history,stream}
    if (braces) for (const part of braces[2].split(",")) named.add(braces[1] + part);
    else named.add(path);
  }
  assert.ok(named.size >= 12, "the docs/API.md route table was not found");
  const missing = [...named].filter((p) => !existsSync(new URL("../app" + p + "/route.ts", import.meta.url)));
  assert.deepEqual(missing, []);
});
