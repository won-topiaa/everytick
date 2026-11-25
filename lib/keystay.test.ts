import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";

// The one-click key is made in the browser tab and signs there. Nothing may put its secret into a request:
// this page was sending it to the order service when one-click was turned off, where nothing read it.
function files(dir: URL): URL[] {
  return readdirSync(dir).flatMap((n) => { const u = new URL(n + (statSync(new URL(n, dir)).isDirectory() ? "/" : ""), dir); return u.pathname.endsWith("/") ? files(u) : /\.tsx?$/.test(n) ? [u] : []; });
}

test("a session key's secret is never put in a request body", () => {
  for (const f of [...files(new URL("../features/", import.meta.url)), ...files(new URL("../ui/", import.meta.url)), ...files(new URL("../app/", import.meta.url))]) {
    const src = readFileSync(f, "utf8");
    for (const call of src.match(/(prepare|fetch|JSON\.stringify)\(\{[^;]*?\}\)/g) || []) assert.ok(!/secret/i.test(call), f.pathname.split("/web/")[1] + ": " + call.slice(0, 90));
  }
});
