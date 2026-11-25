/**
 * When locked tokens unlock. A holder marked "Jupiter Lock" is an escrow of Jupiter's lock program
 * (LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn): its account says who receives the tokens, when the first part
 * unlocks (the cliff), how much follows and how often, how much has been claimed — and who, if anyone, can cancel
 * the lock and take the tokens back, which is the fact a "locked" label hides.
 *
 * The layout below was checked against real escrows: what each holds equals cliff + periods × amount − claimed,
 * to the last unit (tests). Other lock programs (Streamflow and the rest) are not read here; their rows stay as
 * the source labels them. Nothing in this file needs the network.
 */
import { b58 } from "../../spot/model/tapeparse.ts";

export const JUP_LOCK_PROGRAM = "LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn";
const ESCROW_DISC = [244, 119, 183, 4, 73, 116, 135, 195];
const ESCROW_BYTES = 296;

export type CancelBy = "nobody" | "creator" | "recipient" | "either";
const CANCEL: CancelBy[] = ["nobody", "creator", "recipient", "either"];

export interface LockEscrow {
  recipient: string; mint: string; creator: string;
  /** who may cancel it; a cancelled lock pays out what had unlocked and returns the rest to its creator */
  cancel: CancelBy;
  /** seconds since 1970: the first unlock, and the gap between the ones that follow */
  cliffTime: number; frequency: number;
  /** raw units: unlocked at the cliff, then per period, for so many periods; and claimed so far */
  cliffAmount: bigint; perPeriod: bigint; periods: number; claimed: bigint;
  /** set when it was cancelled */
  cancelledAt: number;
}

/** An escrow account of Jupiter's lock program, or null if the bytes are not one. */
export function readJupLock(d: Uint8Array): LockEscrow | null {
  if (d.length < ESCROW_BYTES || !ESCROW_DISC.every((b, i) => d[i] === b)) return null;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const u64 = (at: number) => v.getBigUint64(at, true);
  const secs = (at: number) => { const n = u64(at); return n > 0xffffffffn ? 0xffffffff : Number(n); };   // far beyond any real date: capped
  const periods = u64(176);
  return {
    recipient: b58(d.subarray(8, 40)), mint: b58(d.subarray(40, 72)), creator: b58(d.subarray(72, 104)),
    cancel: CANCEL[d[138]] ?? "either",          // a mode we do not know is not assumed safe
    cliffTime: secs(144), frequency: secs(152), cliffAmount: u64(160), perPeriod: u64(168),
    periods: periods > 1_000_000n ? 1_000_000 : Number(periods), claimed: u64(184), cancelledAt: secs(200),
  };
}

export interface LockSchedule {
  /** raw units over the whole schedule; unlocked by `now` (claimed or not); still locked */
  total: bigint; unlocked: bigint; locked: bigint;
  /** the next unlock: when (seconds) and how much; null when everything has unlocked */
  next: { at: number; amount: bigint } | null;
  /** when the last part unlocks */
  endsAt: number;
}
/** Where a lock stands at `now` (seconds). The program's own rule: nothing before the cliff, then whole periods. */
export function lockSchedule(e: LockEscrow, now: number): LockSchedule {
  const total = e.cliffAmount + e.perPeriod * BigInt(e.periods);
  const endsAt = e.cliffTime + e.frequency * e.periods;
  if (now < e.cliffTime) return { total, unlocked: 0n, locked: total, next: { at: e.cliffTime, amount: e.cliffAmount }, endsAt };
  const passed = e.frequency > 0 ? Math.min(e.periods, Math.floor((now - e.cliffTime) / e.frequency)) : e.periods;
  const unlocked = e.cliffAmount + e.perPeriod * BigInt(passed);
  const next = passed < e.periods && e.perPeriod > 0n ? { at: e.cliffTime + e.frequency * (passed + 1), amount: e.perPeriod } : null;
  return { total, unlocked, locked: total - unlocked, next, endsAt };
}

/** What a holders row says about a lock (times in milliseconds, parts of what the lock was made with). */
export interface LockView {
  /** the next unlock, and the part of the whole lock it releases (0..1); null when all of it has unlocked */
  nextAt: number | null; nextPart: number | null;
  endsAt: number;
  /** the part already unlocked, claimed or waiting to be (0..1) */
  unlockedPart: number;
  cancel: CancelBy;
  /** it has been cancelled */
  cancelled: boolean;
}
export function lockView(e: LockEscrow, nowMs: number): LockView {
  const s = lockSchedule(e, Math.floor(nowMs / 1000));
  const part = (n: bigint) => (s.total > 0n ? Number((n * 1_000_000n) / s.total) / 1_000_000 : 0);
  return {
    nextAt: s.next ? s.next.at * 1000 : null, nextPart: s.next ? part(s.next.amount) : null,
    endsAt: s.endsAt * 1000, unlockedPart: part(s.unlocked), cancel: e.cancel, cancelled: e.cancelledAt > 0,
  };
}

/** "1 Feb 2027" — a date in UTC, the same everywhere it is read. */
export const lockDay = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** One line about a lock for its row: when it next unlocks and, if someone can undo it, who. */
export function lockLine(v: LockView): string {
  const when = v.cancelled ? "cancelled" : v.nextAt == null ? "fully unlocked" : (v.nextPart != null && v.nextPart >= 0.995 ? "unlocks " : "next unlock ") + lockDay(v.nextAt);
  const who = v.cancelled || v.cancel === "nobody" ? "" : v.cancel === "creator" ? "; its creator can cancel it" : v.cancel === "recipient" ? "; its recipient can cancel it" : "; its creator or recipient can cancel it";
  return when + who;
}
