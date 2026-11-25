import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";

/**
 * What traders read, enforced. Two kinds of text leak out of a codebase and make a product look unfinished:
 *   1. raw error text — a wallet's "WalletSignTransactionError", a node's "custom program error: 0x1771", a
 *      browser's "Failed to fetch". Every failure shown on screen goes through lib/saywhy.ts, which turns known
 *      causes into a sentence and anything else into the action's own fallback.
 *   2. developer words in the interface — undefined, NaN, TODO, gRPC, endpoint… Found by reading every piece of
 *      JSX text and every title, placeholder, label and alt in the client code.
 * Server code (features/*\/server, app/api) is not read here: it answers programs, and what it says reaches a
 * person only through (1).
 */
const ts = createRequire(import.meta.url)("typescript");
const root = new URL("../", import.meta.url).pathname;
const files: string[] = [];
const walk = (d: string) => { for (const f of readdirSync(d)) { const p = d + "/" + f; if (f === "node_modules" || f.startsWith(".") || f === "server" || p.includes("/app/api")) continue; if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)) files.push(p); } };
["app", "features", "lib"].forEach((d) => walk(root + d));

test("no raw error text reaches the screen: every caught error goes through sayWhy", () => {
  // what showing an error's own text looks like; console lines and the two chunk-reload screens are fine
  const RAW = /(\((e|err|error) as Error\)\??\.message|(e|err|error) instanceof Error \? (e|err|error)\.message|String\((e|err|error)\)|String\((e|err|error)\.message)/;
  const allowed = ["app/error.tsx", "app/global-error.tsx", "lib/saywhy.ts", "features/scout/model/intel.ts" /* reads a node error to decide, never shows it */];
  const bad: string[] = [];
  for (const f of files) {
    const rel = f.slice(root.length);
    if (allowed.includes(rel)) continue;
    readFileSync(f, "utf8").split("\n").forEach((line, i) => { if (RAW.test(line) && !/console\.(warn|error|log)/.test(line) && !/\.test\(String\(/.test(line)) bad.push(`${rel}:${i + 1}`); });
  }
  assert.deepEqual(bad, []);
});

test("no developer words in what traders read", () => {
  const WORDS = /\b(undefined|NaN|TODO|FIXME|XXX|lorem|ipsum|foo|debug|gRPC|Yellowstone|commitment|endpoint|payload|localhost|stack ?trace|null pointer|placeholder text|mock|stub)\b/i;
  const bad: string[] = [];
  for (const f of files.filter((x) => x.endsWith(".tsx"))) {
    const src = ts.createSourceFile(f, readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const say = (n: { getStart(): number }, t: string) => { if (WORDS.test(t)) bad.push(`${f.slice(root.length)}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1} "${t.slice(0, 80)}"`); };
    const visit = (n: any) => {
      if (ts.isJsxText(n) && n.text.trim()) say(n, n.text.trim());
      if (ts.isJsxAttribute(n) && n.initializer && ts.isStringLiteral(n.initializer) && /^(title|placeholder|aria-label|alt|label)$/.test(n.name.getText())) say(n, n.initializer.text);
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  assert.deepEqual(bad, []);
});
