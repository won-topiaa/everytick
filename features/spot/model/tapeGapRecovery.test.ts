import test from "node:test";
import assert from "node:assert/strict";
import { TapeGapRecovery } from "./tapeGapRecovery.ts";
test("a reconnect during the outage poll retains the entire window, including a second reconnect", async () => {
  const q=new TapeGapRecovery();
  let finish!: (v:boolean)=>void;
  const poll=q.run(1000,950,()=>new Promise(r=>{finish=r;}));
  q.request(100);
  await q.run(1100,null,async()=>assert.fail("concurrent read"));
  q.request(500);
  finish(true); await poll;
  const calls: number[]=[];
  await q.run(1200,null,async (since,full)=>{assert.equal(full,true);calls.push(since);return true;});
  assert.deepEqual(calls,[100]);
  assert.equal(q.pendingSince,null);
});
test("partial RPC response is retried with backoff and ordinary polls cannot clear pending recovery", async () => {
  const q=new TapeGapRecovery();
  q.request(100);
  await q.run(Date.now(),null,async()=>false);
  assert.equal(q.failures,1);
  const retry=q.nextAttempt;
  await q.run(retry-1,123,async (since,full)=>{assert.equal(full,false);assert.equal(since,123);return true;});
  assert.equal(q.pendingSince,100);
  await q.run(retry,null,async(since,full)=>{assert.equal(since,100);assert.equal(full,true);return true;});
  assert.equal(q.failures,0);
  assert.equal(q.pendingSince,null);
});
