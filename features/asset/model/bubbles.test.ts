import { test } from "node:test";
import assert from "node:assert/strict";
import { cluster, layout, summarize } from "./bubbles.ts";

const n = (address: string, share: number, funder: string | null, kind = "wallet") => ({ address, share, kind, label: null, funder });
test("a shared funder and a transfer join wallets; a pool never joins", () => {
  const { nodes, clusters } = cluster(
    [n("A", 0.05, "F"), n("B", 0.04, "F"), n("C", 0.03, null), n("D", 0.02, "G"), n("P", 0.3, "F", "pool")],
    [{ a: "C", b: "D", kind: "token" }, { a: "A", b: "P", kind: "token" }],
  );
  assert.deepEqual(clusters.map((c) => [c.size, Math.round(c.share * 100), c.funder]), [[2, 9, "F"], [2, 5, null]]);
  assert.equal(nodes.find((x) => x.address === "P")!.cluster, 0);
  assert.match(summarize(clusters, 5), /^14% of the supply sits in 2 clusters/);
  assert.match(summarize([], 50), /None of the 50/);
});
test("layout: every bubble inside the frame, none on another, the same each time", () => {
  const { nodes } = cluster(Array.from({ length: 40 }, (_, i) => n("W" + i, 0.1 / (i + 1), i % 5 ? null : "F")), []);
  const a = layout(nodes, [], 600, 400), b = layout(nodes, [], 600, 400);
  assert.deepEqual(a, b);
  for (const q of a) { assert.ok(q.x >= q.r - 1e-6 && q.x <= 600 - q.r + 1e-6 && q.y >= q.r - 1e-6 && q.y <= 400 - q.r + 1e-6); }
  let overlap = 0; for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) if (Math.hypot(a[i].x - a[j].x, a[i].y - a[j].y) < a[i].r + a[j].r - 2) overlap++;
  assert.ok(overlap <= 2, "overlaps " + overlap);
});
test("wallets sharing a funder are drawn tied to the first of them", () => {
  const { links } = cluster([n("A", 0.05, "F"), n("B", 0.04, "F"), n("C", 0.03, "F")], []);
  assert.deepEqual(links, [{ a: "A", b: "B", kind: "funder" }, { a: "A", b: "C", kind: "funder" }]);
});
