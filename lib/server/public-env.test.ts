import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const installer = readFileSync(new URL("../../deploy/install-terminal.sh", import.meta.url), "utf8");
const start = installer.indexOf('if [ -s "$ENVDIR/terminal.env" ]; then');
const end = installer.indexOf('\nif [ "${SKIP_TESTS', start);
assert.ok(start >= 0 && end > start);
const loader = installer.slice(start, end);

function withEnv(text: (dir: string) => string, check: (result: ReturnType<typeof spawnSync>, dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "et-public-env-"));
  try {
    writeFileSync(join(dir, "terminal.env"), text(dir));
    const result = spawnSync("bash", ["-c", `set -euo pipefail\n${loader}\nnode -e 'console.log(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("NEXT_PUBLIC_")))))'`],
      { encoding: "utf8", env: { PATH: process.env.PATH, NODE_ENV: "test", ENVDIR: dir } });
    check(result, dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the installer's public env loader preserves data, spaces, equals, quotes and a final line without newline", () => {
  withEnv(() => [
    "# ignored", "SECRET_KEY=not exported", "NEXT_PUBLIC_PLAIN=public-id",
    'NEXT_PUBLIC_DOUBLE="hello world=a=b"', "NEXT_PUBLIC_SINGLE='one two=three'",
    "NEXT_PUBLIC_EMPTY=", "NEXT_PUBLIC_SPACES= a b ", "NEXT_PUBLIC_LAST=last",
  ].join("\n"), (result) => {
    assert.equal(result.status, 0, String(result.stderr));
    assert.deepEqual(JSON.parse(String(result.stdout)), {
      NEXT_PUBLIC_PLAIN: "public-id", NEXT_PUBLIC_DOUBLE: "hello world=a=b",
      NEXT_PUBLIC_SINGLE: "one two=three", NEXT_PUBLIC_EMPTY: "",
      NEXT_PUBLIC_SPACES: " a b ", NEXT_PUBLIC_LAST: "last",
    });
  });
});

test("the installer's public env loader never executes command, variable, backtick or semicolon contents", () => {
  withEnv(dir => [
    `NEXT_PUBLIC_COMMAND="$(touch ${dir}/command)"`,
    `NEXT_PUBLIC_BACKTICK=\`touch ${dir}/backtick\``,
    `NEXT_PUBLIC_SEMICOLON=ok; touch ${dir}/semicolon`,
    "NEXT_PUBLIC_VARIABLE=${HOME}",
  ].join("\n"), (result, dir) => {
    assert.equal(result.status, 0, String(result.stderr));
    const values = JSON.parse(String(result.stdout));
    assert.equal(values.NEXT_PUBLIC_COMMAND, `$(touch ${dir}/command)`);
    assert.equal(values.NEXT_PUBLIC_BACKTICK, `\`touch ${dir}/backtick\``);
    assert.equal(values.NEXT_PUBLIC_SEMICOLON, `ok; touch ${dir}/semicolon`);
    assert.equal(values.NEXT_PUBLIC_VARIABLE, "${HOME}");
    for (const name of ["command", "backtick", "semicolon"]) assert.equal(existsSync(join(dir, name)), false);
  });
});

test("the installer's public env loader refuses unsupported syntax without echoing values", () => {
  for (const line of ['NEXT_PUBLIC_X="unclosed', "NEXT_PUBLIC_X='unclosed", "NEXT_PUBLIC_X=has\\escape", "NEXT_PUBLIC_X=value # comment", "NEXT_PUBLIC_BAD-KEY=private"]) {
    withEnv(() => line, result => {
      assert.notEqual(result.status, 0);
      assert.match(String(result.stderr), /NEXT_PUBLIC.*line 1/);
      assert.equal(String(result.stderr).includes(line.split("=")[1]), false);
    });
  }
});
