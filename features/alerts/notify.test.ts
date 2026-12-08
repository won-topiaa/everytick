import test from "node:test";
import assert from "node:assert/strict";
import { deliver, MAX_ATTEMPTS, messageFor, type DeliverDeps } from "./notify.ts";

const harness = (over: Partial<DeliverDeps> = {}) => {
  const marks: [number[], string][] = [], sent: [number, string][] = [];
  const deps: DeliverDeps = {
    chatsOf: (w) => (w === "linked" ? [7, 8] : []),
    say: async (chat, text) => { sent.push([chat, text]); return {}; },
    mark: (ids, d) => { marks.push([ids, d]); },
    telegram: true, site: "https://x.test", ...over,
  };
  return { deps, marks, sent };
};

test("firings are said once per wallet per pass, to each linked chat", async () => {
  const h = harness();
  await deliver([{ id: 1, wallet: "linked", text: "A", attempts: 0 }, { id: 2, wallet: "linked", text: "B", attempts: 0 }, { id: 3, wallet: "lonely", text: "C", attempts: 0 }], h.deps);
  assert.equal(h.sent.length, 2);
  assert.match(h.sent[0][1], /2 chart alerts\n\nA\n\nB/);
  assert.deepEqual(h.marks, [[[1, 2], "sent"], [[3], "no_telegram"]]);
});

test("no bot here: nothing is tried, the firings are kept as not sent", async () => {
  const h = harness({ telegram: false });
  await deliver([{ id: 1, wallet: "linked", text: "A", attempts: 0 }], h.deps);
  assert.equal(h.sent.length, 0);
  assert.deepEqual(h.marks, [[[1], "no_telegram"]]);
});

test("Telegram refusing is tried again, then given up", async () => {
  const h = harness({ say: async () => null });
  await deliver([{ id: 1, wallet: "linked", text: "A", attempts: 0 }, { id: 2, wallet: "linked", text: "B", attempts: MAX_ATTEMPTS - 1 }], h.deps);
  assert.deepEqual(h.marks, [[[2], "failed"], [[1], "retry"]]);
  const thrown = harness({ say: async () => { throw new Error("down"); } });
  await deliver([{ id: 1, wallet: "linked", text: "A", attempts: 0 }], thrown.deps);
  assert.deepEqual(thrown.marks, [[[1], "retry"]]);
});

test("a long batch stays inside one Telegram message", () => {
  const m = messageFor(Array.from({ length: 100 }, (_, i) => "rule " + i + " " + "x".repeat(80)));
  assert.ok(m.length <= 4096);
  assert.match(m, /…and \d+ more on everytick\./);
});
