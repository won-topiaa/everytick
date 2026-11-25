import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chainBorrowThenDeposit, COMPUTE_BUDGET, decimalUnits, DEPOSIT_UNITS, fromKamino, KLEND as KLEND_PROGRAM, MAX_UNITS, mergeBudget, refreshesObligation, refreshesReserve, refuseCombo, signersOf, unitLimit, type PlainIx } from "./combo.ts";
import { createHash } from "node:crypto";

// Kamino's answer to POST /ktx/klend/deposit-instructions for a wallet that had never used the market
// (1 USDC into the main market's USDC reserve), 2026-11-11
const kamino = JSON.parse(readFileSync(new URL("./fixtures/combo/kamino-deposit.json", import.meta.url), "utf8"));
const WALLET = "Ew6iUFb1dwu2fy1apprCJBa27mnpV6rZTe9XYeDnfQZc";
const KLEND = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";

test("Kamino's instructions become ours, with the wallet as their only signer", () => {
  const ixs: PlainIx[] = kamino.instructions.map(fromKamino);
  assert.equal(ixs.length, 9);
  assert.equal(ixs[0].programId, COMPUTE_BUDGET);
  assert.equal(ixs.filter((i) => i.programId === KLEND).length, 6);
  assert.deepEqual(signersOf(ixs), [WALLET]);
  // the deposit itself: 17 accounts, the wallet first and writable (it pays in)
  const deposit = ixs[8];
  assert.equal(deposit.accounts.length, 17);
  assert.deepEqual(deposit.accounts[0], { pubkey: WALLET, isSigner: true, isWritable: true });
  assert.ok(deposit.accounts.some((a) => !a.isSigner && !a.isWritable) && deposit.accounts.some((a) => !a.isSigner && a.isWritable));
  assert.equal(Buffer.from(deposit.data, "base64").length, 16);
});

test("an instruction that cannot be read in full is refused, not guessed", () => {
  const good = kamino.instructions[8];
  for (const bad of [
    null, {}, { ...good, programAddress: "not an address" }, { ...good, data: "not base64!" }, { ...good, data: 7 },
    { ...good, accounts: [{ address: WALLET, role: "SIGNER_OF_SOME_NEW_KIND" }] }, { ...good, accounts: [{ address: "x", role: "WRITABLE" }] }, { ...good, accounts: [{ role: "WRITABLE" }] },
    { ...good, accounts: [{ address: WALLET, role: "constructor" }] },
  ]) assert.throws(() => fromKamino(bad));
  assert.deepEqual(fromKamino({ ...good, accounts: undefined }).accounts, []);
});

test("one compute budget for the whole transaction", () => {
  const limit = (units: number): PlainIx => { const d = Buffer.alloc(5); d[0] = 2; d.writeUInt32LE(units, 1); return { programId: COMPUTE_BUDGET, accounts: [], data: d.toString("base64") }; };
  const price: PlainIx = { programId: COMPUTE_BUDGET, accounts: [], data: Buffer.from([3, 0x10, 0x27, 0, 0, 0, 0, 0, 0]).toString("base64") };
  const swapIx: PlainIx = { programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", accounts: [], data: "" };
  const deposit: PlainIx[] = kamino.instructions.map(fromKamino);
  assert.equal(unitLimit(deposit[0]), 1_000_000, "Kamino asks for a million units for itself");
  assert.equal(unitLimit(price), null);
  assert.equal(unitLimit(swapIx), null);
  const { budget, rest } = mergeBudget([limit(310_000), price], deposit);
  assert.deepEqual(budget.map(unitLimit), [310_000 + DEPOSIT_UNITS, null]);
  assert.equal(budget[1], price, "the swap's priority price is kept as it was");
  assert.equal(rest.length, 8);
  assert.ok(rest.every((i) => i.programId !== COMPUTE_BUDGET), "the deposit's own budget is dropped: a second one fails the transaction");
  // a long route: never more than the chain allows
  assert.equal(unitLimit(mergeBudget([limit(1_200_000)], deposit).budget[0]), MAX_UNITS);
  // a swap that set no limit
  assert.equal(unitLimit(mergeBudget([price], deposit).budget[0]), 400_000 + DEPOSIT_UNITS);
});

test("raw units to a decimal, exactly", () => {
  assert.equal(decimalUnits("1234500", 6), "1.2345");
  assert.equal(decimalUnits("1000000", 6), "1");
  assert.equal(decimalUnits("1", 9), "0.000000001");
  assert.equal(decimalUnits("0", 6), "0");
  assert.equal(decimalUnits("000123", 2), "1.23");
  assert.equal(decimalUnits("123", 0), "123");
  // larger than a double holds exactly
  assert.equal(decimalUnits("123456789012345678901", 9), "123456789012.345678901");
  for (const bad of ["1.5", "-3", "", "1e6", "abc"]) assert.throws(() => decimalUnits(bad, 6));
  assert.throws(() => decimalUnits("1", -1));
  assert.throws(() => decimalUnits("1", 1.5));
});

test("only the wallet's own transaction is shown to the wallet", () => {
  assert.equal(refuseCombo(WALLET, WALLET, [WALLET], 1100), null);
  assert.match(refuseCombo(WALLET, KLEND, [WALLET], 1100)!, /not paid by this wallet/);
  assert.match(refuseCombo(WALLET, WALLET, [WALLET, KLEND], 1100)!, /signature other than/);
  assert.match(refuseCombo(WALLET, WALLET, [KLEND], 1100)!, /signature other than/);
  assert.match(refuseCombo(WALLET, WALLET, [], 1100)!, /signature other than/);
  assert.match(refuseCombo(WALLET, WALLET, [WALLET], 1233)!, /too large/);
});

// --- leverage in one transaction: Kamino's own borrow and deposit sets for one real wallet, chained ---------------

const set = (name: string): PlainIx[] => (JSON.parse(readFileSync(new URL("./fixtures/combo/" + name + ".json", import.meta.url), "utf8")).instructions as unknown[]).map(fromKamino);
const USDC_RESERVE = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59", JITOSOL_RESERVE = "EVbyPKrHG6WBfm4dLxLMJpUDY43cCAcHSpV3KYjKsktW";
const disc = (name: string) => [...createHash("sha256").update("global:" + name).digest().subarray(0, 8)];
const first8 = (ix: PlainIx) => [...Buffer.from(ix.data, "base64").subarray(0, 8)];

test("the two instructions are recognised by what they are, not by where they sit", () => {
  const borrow = set("kamino-borrow-usdc");
  const reserves = borrow.filter((i) => refreshesReserve(i)), position = borrow.filter(refreshesObligation);
  assert.equal(reserves.length, 2); assert.equal(position.length, 1);
  for (const r of reserves) assert.deepEqual(first8(r), disc("refresh_reserve"));
  assert.deepEqual(first8(position[0]), disc("refresh_obligation"));
  assert.equal(borrow.filter((i) => refreshesReserve(i, USDC_RESERVE)).length, 1);
  assert.equal(position[0].programId, KLEND_PROGRAM);
  // the borrow itself is the last of the set, and only the wallet signs anything in it
  assert.deepEqual(first8(borrow[borrow.length - 1]), disc("borrow_obligation_liquidity_v2"));
  assert.deepEqual(signersOf(borrow), ["FsJeG4nw8AHuX9uAQ4NNTEosoMUAwGB4zzu3cYtVF7a9"]);
});

test("a position that already owes the token: both sets go in as they are, less their budgets", () => {
  const borrow = set("kamino-borrow-usdc"), deposit = set("kamino-deposit-jitosol");
  const out = chainBorrowThenDeposit(borrow, deposit, USDC_RESERVE, true);
  assert.deepEqual(out.borrow, borrow.filter((i) => i.programId !== COMPUTE_BUDGET));
  assert.deepEqual(out.deposit, deposit.filter((i) => i.programId !== COMPUTE_BUDGET));
  assert.ok(![...out.borrow, ...out.deposit].some((i) => i.programId === COMPUTE_BUDGET));
});

test("a position that supplies the token it now borrows: the reserve is listed a second time, with the loans", () => {
  // this real wallet supplies both JitoSOL and USDC and owes nothing: after the borrow its position has USDC twice.
  // Left as it was, the program answered "Invalid account input" in simulation.
  const deposit = set("kamino-deposit-jitosol");
  const before = deposit.find(refreshesObligation)!.accounts.map((a) => a.pubkey);
  const out = chainBorrowThenDeposit(set("kamino-borrow-usdc"), deposit, USDC_RESERVE, false).deposit;
  assert.deepEqual(out.find(refreshesObligation)!.accounts.map((a) => a.pubkey), [...before, USDC_RESERVE]);
  assert.deepEqual(before.slice(2), [JITOSOL_RESERVE, USDC_RESERVE]);
  // its set already refreshed that reserve: none is added
  assert.equal(out.filter((i) => refreshesReserve(i, USDC_RESERVE)).length, 1);
  assert.equal(out.length, deposit.length - 1);   // only the budget is gone
});

test("a position's first loan, of a token it does not hold: taking the reserve out of Kamino's own set and chaining puts back what Kamino wrote", () => {
  const borrow = set("kamino-borrow-usdc"), real = set("kamino-deposit-jitosol");
  // the same wallet as it would look had it never held USDC: no refresh of that reserve, and it is not on the position's list
  const never = real.filter((i) => !refreshesReserve(i, USDC_RESERVE)).map((i) => (refreshesObligation(i) ? { ...i, accounts: i.accounts.filter((a) => a.pubkey !== USDC_RESERVE) } : i));
  assert.equal(never.length, real.length - 1);
  const out = chainBorrowThenDeposit(borrow, never, USDC_RESERVE, false).deposit;
  const want = real.filter((i) => i.programId !== COMPUTE_BUDGET);
  // the position's refresh lists the same reserves in the same order as Kamino's own, the borrowed one last
  assert.deepEqual(out.find(refreshesObligation), want.find(refreshesObligation));
  assert.equal(out.find(refreshesObligation)!.accounts.at(-1)!.pubkey, USDC_RESERVE);
  // and the same instructions are there, the reserve's refresh ahead of the position's
  const key = (i: PlainIx) => i.programId + ":" + i.data + ":" + i.accounts.map((a) => a.pubkey).join(",");
  assert.deepEqual(out.map(key).sort(), want.map(key).sort());
  assert.ok(out.findIndex((i) => refreshesReserve(i, USDC_RESERVE)) < out.findIndex(refreshesObligation));
  assert.ok(out.findIndex((i) => refreshesReserve(i, JITOSOL_RESERVE)) < out.findIndex(refreshesObligation));
});

test("sets that do not have what chaining relies on are refused, not guessed at", () => {
  const borrow = set("kamino-borrow-usdc"), deposit = set("kamino-deposit-jitosol");
  assert.throws(() => chainBorrowThenDeposit(borrow, deposit.filter((i) => !refreshesObligation(i)), USDC_RESERVE, false), /does not refresh the position/);
  const never = deposit.filter((i) => !refreshesReserve(i, USDC_RESERVE)).map((i) => (refreshesObligation(i) ? { ...i, accounts: i.accounts.filter((a) => a.pubkey !== USDC_RESERVE) } : i));
  assert.throws(() => chainBorrowThenDeposit(borrow.filter((i) => !refreshesReserve(i, USDC_RESERVE)), never, USDC_RESERVE, false), /does not refresh the reserve/);
  assert.throws(() => chainBorrowThenDeposit(borrow, deposit.filter((i) => !refreshesReserve(i, USDC_RESERVE)), USDC_RESERVE, true), /without refreshing it/);
  assert.throws(() => chainBorrowThenDeposit(borrow, never, USDC_RESERVE, true), /does not list its reserve/);
});
