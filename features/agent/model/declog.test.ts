import { test } from "node:test";
import assert from "node:assert/strict";
import { agentVersion, append, canonical, GENESIS, readOf, sha, tally, verify, type Entry, type ProposalBody } from "./declog.ts";

const proposal = (at: number, symbol: string): ProposalBody => ({ kind: "proposal", at, agent: "a1b2c3d4e5f60718", ask: sha("long sol 5x with $100"), read: [readOf("get_market", { symbol }, '{"mark":72.9}')], plan: { symbol, side: "long", leverage: 5, marginUsd: 100, entry: 72.9 }, said: sha("Drafted.") });

test("the same body hashes the same however its keys were ordered", () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: null }], z: undefined }), '{"a":[2,{"c":null,"d":1}],"b":1}');
  assert.equal(canonical({ a: 1, b: 2 }), canonical({ b: 2, a: 1 }));
  assert.equal(readOf("t", { b: 1, a: 2 }, "x").args, '{"a":2,"b":1}');
  assert.equal(sha("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("a chain holds, and a change, a removal or an insertion anywhere breaks it from there", () => {
  const log: Entry[] = [];
  log.push(append(null, proposal(100, "SOL")));
  log.push(append(log[0], { kind: "outcome", at: 130, of: log[0].hash, result: "signed", sig: "5sig" }));
  log.push(append(log[1], proposal(200, "BTC")));
  log.push(append(log[2], { kind: "outcome", at: 210, of: log[2].hash, result: "dismissed" }));
  assert.equal(log[0].prev, GENESIS); assert.deepEqual(log.map((e) => e.seq), [1, 2, 3, 4]);
  assert.deepEqual(verify(log), { ok: true, brokenAt: null });
  // the order made to look better after the fact
  const edited = log.map((e, i) => (i === 0 ? { ...e, body: { ...(e.body as ProposalBody), plan: { ...(e.body as ProposalBody).plan, leverage: 2 } } } : e));
  assert.deepEqual(verify(edited), { ok: false, brokenAt: 1 });
  // a losing proposal and its outcome taken out
  assert.deepEqual(verify([log[0], log[1]]), { ok: true, brokenAt: null });          // a prefix is a whole chain
  assert.deepEqual(verify([log[0], log[3]]), { ok: false, brokenAt: 4 });
  assert.deepEqual(verify([log[2], log[3]]), { ok: false, brokenAt: 3 });
  // one slipped in between
  const forged = append(log[0], proposal(120, "ETH"));
  assert.equal(verify([log[0], forged, log[1]]).ok, false);
  assert.deepEqual(tally(log), { proposals: 2, signed: 1, dismissed: 1, open: 0 });
  assert.deepEqual(tally(log.slice(0, 3)), { proposals: 2, signed: 1, dismissed: 0, open: 1 });
});

test("an agent is its model, its instructions and its tools: any of them changing is another agent", () => {
  const a = agentVersion("m-1", "be careful", ["get_market", "draft_order"]);
  assert.equal(a.length, 16);
  assert.equal(a, agentVersion("m-1", "be careful", ["draft_order", "get_market"]));
  assert.notEqual(a, agentVersion("m-2", "be careful", ["get_market", "draft_order"]));
  assert.notEqual(a, agentVersion("m-1", "be bold", ["get_market", "draft_order"]));
  assert.notEqual(a, agentVersion("m-1", "be careful", ["get_market"]));
});
