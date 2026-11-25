import { test } from "node:test";
import assert from "node:assert/strict";
import { makeShared } from "./sharedget.ts";

function setup() {
  let t = 0; const calls: string[] = []; const open: { url: string; ok: (v: unknown) => void; fail: (e: Error) => void }[] = [];
  const get = makeShared((url) => { calls.push(url); return new Promise((ok, fail) => open.push({ url, ok, fail })); }, () => t);
  return { get, calls, open, tick: (ms: number) => { t += ms; } };
}

test("blocks that ask for the same address while it is on its way share one request", async () => {
  const s = setup();
  const a = s.get("/x"), b = s.get("/x"), c = s.get("/y");
  s.tick(5000); const d = s.get("/x");            // however long it takes
  assert.deepEqual(s.calls, ["/x", "/y"]);
  s.open[0].ok({ n: 1 }); s.open[1].ok({ n: 2 });
  assert.deepEqual([await a, await b, await d, await c], [{ n: 1 }, { n: 1 }, { n: 1 }, { n: 2 }]);
  assert.equal(await a, await b);                  // the same object: read, not changed
});

test("an answer is shared only for as long as the caller says it is fresh", async () => {
  const s = setup();
  const a = s.get("/x", 1000); s.open[0].ok(1); await a;
  s.tick(900); await s.get("/x", 1000); assert.equal(s.calls.length, 1);
  s.tick(200); void s.get("/x", 1000); assert.equal(s.calls.length, 2);
  // a caller that wants it new gets it new, even right after an answer
  s.open[1].ok(2); await Promise.resolve(); await Promise.resolve();
  void s.get("/x"); assert.equal(s.calls.length, 3);
});

test("a failure is not handed to the next caller", async () => {
  const s = setup();
  const a = s.get("/x", 1000); s.open[0].fail(new Error("down"));
  await assert.rejects(a);
  void s.get("/x", 1000); assert.equal(s.calls.length, 2);
});
