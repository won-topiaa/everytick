import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";

// A style attribute is for a value that comes from data: a bar's width, a logo's size, a series colour.
// A style attribute whose every value is written out (width: 72, display: "flex") is a CSS rule in the wrong
// place: fifty-odd of those were moved to named classes, and this keeps them from coming back.
function files(dir: URL): URL[] {
  return readdirSync(dir).flatMap((n) => { const u = new URL(n + (statSync(new URL(n, dir)).isDirectory() ? "/" : ""), dir); return u.pathname.endsWith("/") ? files(u) : /\.tsx$/.test(n) ? [u] : []; });
}
/** the values of a one-level object literal, split at its top-level commas */
function values(body: string): string[] {
  const out: string[] = []; let depth = 0, quote = "", cur = "";
  for (const ch of body) {
    if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; cur += ch; continue; }
    if ("([{".includes(ch)) depth++; if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((pair) => pair.slice(pair.indexOf(":") + 1).trim());
}
const fixed = (v: string) => /^-?\d+(\.\d+)?$/.test(v) || /^"[^"]*"$/.test(v) || /^'[^']*'$/.test(v);

test("splitting an object's values", () => {
  assert.deepEqual(values(' width: 72, display: "inline-block" '), ["72", '"inline-block"']);
  assert.deepEqual(values(' background: "rgba(0, 0, 0, .5)", width: pct(a, b) '), ['"rgba(0, 0, 0, .5)"', "pct(a, b)"]);
  assert.equal(fixed("72"), true); assert.equal(fixed('"flex"'), true); assert.equal(fixed("size"), false); assert.equal(fixed('w + "%"'), false);
});

test("no style attribute in a component is made only of written-out values", () => {
  const bad: string[] = [];
  for (const f of [...files(new URL("../features/", import.meta.url)), ...files(new URL("../ui/", import.meta.url))]) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/style=\{\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}\}/g)) {
      const vals = values(m[1]);
      if (vals.length && vals.every(fixed)) bad.push(f.pathname.split("/web/")[1] + ": " + m[0].slice(0, 80));
    }
  }
  assert.deepEqual(bad, []);
});
