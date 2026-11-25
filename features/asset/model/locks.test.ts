import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JUP_LOCK_PROGRAM, lockDay, lockLine, lockSchedule, lockView, readJupLock, type LockEscrow } from "./locks.ts";

const fx = JSON.parse(readFileSync(new URL("./fixtures/locks/jup.json", import.meta.url), "utf8")) as { accounts: { address: string; owner: string; data: string }[] };
const escrow = (i: number) => readJupLock(Uint8Array.from(Buffer.from(fx.accounts[i].data, "base64")))!;
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const day = (iso: string) => Date.parse(iso + "T00:00:00Z") / 1000;

test("three real escrows read as locks of JUP, and hold what their schedule says is left", () => {
  // what Jupiter's holder list showed each of them holding that day, in JUP
  const held = [94414767.978779, 31471589.283002, 10490529.7];
  for (let i = 0; i < 3; i++) {
    assert.equal(fx.accounts[i].owner, JUP_LOCK_PROGRAM);
    const e = escrow(i);
    assert.equal(e.mint, JUP);
    assert.equal(e.claimed, 0n); assert.equal(e.cancelledAt, 0);
    const s = lockSchedule(e, day("2026-11-12"));
    assert.equal(s.unlocked, 0n);
    // the first holds 1.6 JUP more than its schedule (someone sent it a little extra); the other two match to the unit
    assert.ok(Math.abs(Number(s.total) / 1e6 - held[i]) < (i === 0 ? 2 : 1e-6), String(s.total));
  }
});

test("who can cancel is read from the account, and it differs between them", () => {
  assert.deepEqual([escrow(0).cancel, escrow(1).cancel, escrow(2).cancel], ["creator", "recipient", "nobody"]);
  assert.equal(escrow(0).creator, "F4zqSudk7rmdKuav7MjT9bhoJmf7c3js97Di37a1LZ7o");
  assert.equal(escrow(0).recipient, escrow(0).creator);   // locked to its own creator, who can also cancel it
});

test("the schedule: nothing before the cliff, almost all of it at the cliff, the rest a day later", () => {
  const e = escrow(1);
  // the cliff is at 14:15 UTC on 2 Feb 2027, to the second
  assert.equal(e.cliffTime, Date.parse("2027-02-02T14:15:00Z") / 1000); assert.equal(e.frequency, 86400); assert.equal(e.periods, 1);
  const before = lockSchedule(e, e.cliffTime - 1);
  assert.equal(before.unlocked, 0n); assert.deepEqual(before.next, { at: e.cliffTime, amount: 31428536493286n });
  const at = lockSchedule(e, e.cliffTime);
  assert.equal(at.unlocked, 31428536493286n); assert.deepEqual(at.next, { at: e.cliffTime + 86400, amount: 43052789716n });
  assert.equal(lockSchedule(e, e.cliffTime + 86399).unlocked, 31428536493286n);
  const after = lockSchedule(e, e.cliffTime + 86400);
  assert.equal(after.unlocked, after.total); assert.equal(after.locked, 0n); assert.equal(after.next, null);
  assert.equal(after.endsAt, e.cliffTime + 86400);
  assert.equal(lockSchedule(e, day("2030-01-01")).unlocked, after.total);   // never more than the whole
});

test("a row's line says when, and who can undo it", () => {
  const now = Date.parse("2026-11-12T00:00:00Z");
  assert.equal(lockLine(lockView(escrow(2), now)), "unlocks 31 Jan 2027");
  assert.equal(lockLine(lockView(escrow(0), now)), "unlocks 1 Feb 2027; its creator can cancel it");
  assert.equal(lockLine(lockView(escrow(1), now)), "unlocks 2 Feb 2027; its recipient can cancel it");
  // between the cliff and the last day: the small remainder is "next", not the whole
  assert.equal(lockLine(lockView(escrow(1), Date.parse("2027-02-02T12:00:00Z"))), "unlocks 2 Feb 2027; its recipient can cancel it");   // still two hours before
  assert.equal(lockLine(lockView(escrow(1), Date.parse("2027-02-02T15:00:00Z"))), "next unlock 3 Feb 2027; its recipient can cancel it");
  assert.equal(lockLine(lockView(escrow(2), Date.parse("2028-01-01T00:00:00Z"))), "fully unlocked");
  assert.equal(lockDay(Date.parse("2027-02-01T23:59:59Z")), "1 Feb 2027");
  const v = lockView(escrow(1), now);
  assert.ok(v.nextPart! > 0.998 && v.nextPart! < 1); assert.equal(v.unlockedPart, 0); assert.equal(v.cancelled, false);
});

test("a linear lock: a quarter at the cliff, then monthly", () => {
  const e: LockEscrow = { recipient: "R", mint: "M", creator: "C", cancel: "either", cliffTime: 1000, frequency: 100, cliffAmount: 250n, perPeriod: 250n, periods: 3, claimed: 300n, cancelledAt: 0 };
  assert.equal(lockSchedule(e, 999).unlocked, 0n);
  assert.equal(lockSchedule(e, 1000).unlocked, 250n);
  assert.equal(lockSchedule(e, 1199).unlocked, 500n);
  assert.deepEqual(lockSchedule(e, 1199).next, { at: 1200, amount: 250n });
  assert.equal(lockSchedule(e, 1300).locked, 0n);
  assert.equal(lockLine(lockView(e, 1_050_000)), "next unlock " + lockDay(1_100_000) + "; its creator or recipient can cancel it");
  assert.equal(lockLine(lockView({ ...e, cancelledAt: 1100 }, 1_050_000)), "cancelled");
  // a frequency of zero cannot divide: everything after the cliff counts as unlocked
  assert.equal(lockSchedule({ ...e, frequency: 0 }, 1000).unlocked, 1000n);
});

test("what is not an escrow reads as nothing, and an unknown cancel mode is not taken for safe", () => {
  assert.equal(readJupLock(new Uint8Array(296)), null);
  assert.equal(readJupLock(new Uint8Array(10)), null);
  const raw = Uint8Array.from(Buffer.from(fx.accounts[2].data, "base64"));
  raw[138] = 9;
  assert.equal(readJupLock(raw)!.cancel, "either");
});
