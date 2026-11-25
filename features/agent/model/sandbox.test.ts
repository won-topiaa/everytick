import { test } from "node:test";
import assert from "node:assert/strict";
import { localAgentAllowed, allowedTool, canStart, LIMITS, readLine, runSpec, sandboxName, spentToday, BUDGET } from "./sandbox.ts";

test("a wallet's sandbox name hides the address and is stable", async () => {
  const a = await sandboxName("6PCXexeNCXdAUp3SNaEB9H1uXq2NCbC19pz1hP2eBgue", "s1");
  assert.match(a, /^w[0-9a-f]{20}$/);
  assert.equal(a, await sandboxName("6PCXexeNCXdAUp3SNaEB9H1uXq2NCbC19pz1hP2eBgue", "s1"));
  assert.notEqual(a, await sandboxName("6PCXexeNCXdAUp3SNaEB9H1uXq2NCbC19pz1hP2eBgue", "s2"));
});

test("the spec: no network, read-only root, no capabilities, memory without swap", () => {
  const s = runSpec({ rootfs: "/r", app: "/a", cgroup: "/et-agent/x" });
  assert.ok(s.linux.namespaces.some((n) => n.type === "network"));
  assert.equal(s.root.readonly, true);
  assert.deepEqual(s.process.capabilities.bounding, []);
  assert.equal(s.process.user.uid, 65534);
  assert.equal(s.linux.resources.memory.swap, s.linux.resources.memory.limit);
  assert.ok(s.mounts.find((m) => m.destination === "/app")!.options!.includes("ro"));
});

test("lines from the sandbox are checked; anything else ends the turn", () => {
  assert.deepEqual(readLine('{"op":"tool","id":"t1","name":"get_book","input":{"symbol":"SOL","x":{"a":1}}}'), { op: "tool", id: "t1", name: "get_book", input: { symbol: "SOL" } });
  assert.ok("error" in readLine("nope"));
  assert.ok("error" in readLine('{"op":"exec","cmd":"curl"}'));
  assert.ok("error" in readLine('{"op":"tool","id":"t 1","name":"get_book"}'));
  assert.ok("error" in readLine(JSON.stringify({ op: "done", text: "ok", notes: "x".repeat(LIMITS.notesBytes + 1) })));
  assert.equal((readLine('{"op":"done","text":"hi","notes":""}') as { text: string }).text, "hi");
});

test("only reading and drafting tools; the screen is not the agent's", () => {
  assert.ok(allowedTool("get_positions")); assert.ok(allowedTool("draft_order"));
  assert.ok(!allowedTool("open_market")); assert.ok(!allowedTool("create_alert"));
});

test("a day's budget resets at UTC midnight", () => {
  const d1 = new Date("2026-11-17T23:59:00Z"), d2 = new Date("2026-11-18T00:01:00Z");
  const s = { day: "2026-11-17", turns: BUDGET.turns, tokens: 10 };
  assert.match(canStart(spentToday(s, d1))!, /40 turns/);
  assert.equal(canStart(spentToday(s, d2)), null);
});

test("only local development and tests can start an ordinary agent child process", () => {
  assert.equal(localAgentAllowed("development", undefined), true);
  assert.equal(localAgentAllowed("test", "all"), true);
  for (const env of ["production", undefined]) assert.equal(localAgentAllowed(env, "all"), false);
  for (const role of ["worker", "web"]) assert.equal(localAgentAllowed("development", role), false);
});
