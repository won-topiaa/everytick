/**
 * Two legs in one transaction: buy a token and supply it to a lending market, signed once, landing together or
 * not at all. The swap's instructions come from Jupiter, the deposit's from Kamino; this file holds the parts of
 * putting them together that need no network, so they can be tested against what the two services really send.
 *
 * Why "or not at all" is true: a Solana transaction is atomic. If the deposit fails, the swap that ran before it in
 * the same transaction is undone with it, and only the network fee is spent.
 */
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
/** the most compute one transaction may ask for */
export const MAX_UNITS = 1_400_000;
/** what the deposit and its account set-up are given on top of the swap's own limit */
export const DEPOSIT_UNITS = 450_000;

/** an instruction in the shape our transaction builder takes (the shape Jupiter sends) */
export interface PlainIx { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }

const ROLE: Record<string, { isSigner: boolean; isWritable: boolean }> = {
  READONLY: { isSigner: false, isWritable: false }, WRITABLE: { isSigner: false, isWritable: true },
  READONLY_SIGNER: { isSigner: true, isWritable: false }, WRITABLE_SIGNER: { isSigner: true, isWritable: true },
};

/**
 * One instruction as Kamino's API sends it ({ programAddress, accounts: [{ address, role }], data }) → ours.
 * Throws on anything it does not recognise: an account role we do not know could be a signature we would be
 * asking the wallet for without knowing it.
 */
export function fromKamino(raw: unknown): PlainIx {
  const ix = raw as { programAddress?: unknown; accounts?: unknown; data?: unknown };
  if (!ix || typeof ix.programAddress !== "string" || !ADDRESS.test(ix.programAddress)) throw new Error("an instruction without a program");
  if (typeof ix.data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(ix.data)) throw new Error("an instruction whose data is not base64");
  const accounts = (Array.isArray(ix.accounts) ? ix.accounts : []).map((a: { address?: unknown; role?: unknown }) => {
    const role = typeof a?.role === "string" && Object.hasOwn(ROLE, a.role) ? ROLE[a.role] : null;
    if (!role || typeof a.address !== "string" || !ADDRESS.test(a.address)) throw new Error("an instruction account we cannot read");
    return { pubkey: a.address, ...role };
  });
  return { programId: ix.programAddress, accounts, data: ix.data };
}

/** Every address an instruction asks to sign with. */
export const signersOf = (ixs: PlainIx[]): string[] => [...new Set(ixs.flatMap((i) => i.accounts.filter((a) => a.isSigner).map((a) => a.pubkey)))];

const bytes = (b64: string) => Uint8Array.from(Buffer.from(b64, "base64"));
/** The compute-unit limit an instruction sets (ComputeBudget, tag 2, u32 little-endian), or null if it is not that. */
export function unitLimit(ix: PlainIx): number | null {
  if (ix.programId !== COMPUTE_BUDGET) return null;
  const d = bytes(ix.data);
  return d.length === 5 && d[0] === 2 ? (d[1] | (d[2] << 8) | (d[3] << 16) | (d[4] << 24)) >>> 0 : null;
}
function limitIx(units: number): PlainIx {
  const d = Buffer.alloc(5); d[0] = 2; d.writeUInt32LE(units, 1);
  return { programId: COMPUTE_BUDGET, accounts: [], data: d.toString("base64") };
}

/**
 * The compute-budget instructions for the whole transaction. A transaction may carry each kind once, so the two
 * services' own cannot simply be put side by side: the swap's price setting is kept, its limit is raised by what
 * the deposit needs (capped at the chain's maximum), and the deposit's own budget instructions are dropped.
 */
export function mergeBudget(swapBudget: PlainIx[], depositIxs: PlainIx[], more = 0): { budget: PlainIx[]; rest: PlainIx[] } {
  const own = swapBudget.find((i) => unitLimit(i) != null);
  const base = own ? (unitLimit(own) as number) : 400_000;
  // `more`: what any further steps in the same transaction need on top of the swap and the deposit
  const budget = [limitIx(Math.min(MAX_UNITS, base + DEPOSIT_UNITS + Math.max(0, more))), ...swapBudget.filter((i) => i.programId === COMPUTE_BUDGET && unitLimit(i) == null)];
  return { budget, rest: depositIxs.filter((i) => i.programId !== COMPUTE_BUDGET) };
}

/** Raw token units as a decimal number in text, exactly ("1234500", 6 → "1.2345"); no floating point on the way. */
export function decimalUnits(raw: string, decimals: number): string {
  if (!/^\d+$/.test(raw) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error("not an amount");
  const s = raw.replace(/^0+(?=\d)/, "").padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals), frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? whole + "." + frac : whole;
}

/**
 * Why a built transaction must not be shown to the wallet, or null. It has to be the wallet's own and nobody
 * else's: it pays, it is the only signer, and it fits in one transaction.
 */
export function refuseCombo(wallet: string, payer: string, signers: string[], size: number): string | null {
  if (payer !== wallet) return "The transaction is not paid by this wallet.";
  if (signers.length !== 1 || signers[0] !== wallet) return "The transaction asks for a signature other than this wallet's.";
  if (size > 1232) return "This route is too large to buy and supply in one transaction. Do the two steps separately, or try another size.";
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// leverage in one transaction: borrow, buy, supply

export const KLEND = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";
/** the first eight bytes of two of the lending program's instructions (sha256 of "global:<name>"; checked in the tests) */
const REFRESH_RESERVE = [2, 218, 138, 235, 79, 201, 25, 102];
const REFRESH_OBLIGATION = [33, 132, 147, 228, 151, 192, 72, 89];
const isKlend = (ix: PlainIx, disc: number[]) => { if (ix.programId !== KLEND) return false; const d = bytes(ix.data); return disc.every((b, i) => d[i] === b); };
export const refreshesReserve = (ix: PlainIx, reserve?: string) => isKlend(ix, REFRESH_RESERVE) && (!reserve || ix.accounts[0]?.pubkey === reserve);
export const refreshesObligation = (ix: PlainIx) => isKlend(ix, REFRESH_OBLIGATION);

/**
 * Borrow against what is supplied, then (after a swap the caller puts between the two) supply what was bought —
 * the two sets of instructions as Kamino's API gives them, made to follow one another in one transaction.
 *
 * Each set was written for the position as it stands now. After the borrow it has changed in one way that the
 * deposit's set cannot know: if the position did not owe that token before, it now has one more loan, and the
 * lending program wants that reserve refreshed and listed (after the deposits, with the loans) when the position
 * is refreshed again. So the deposit's own "refresh the position" gets the borrowed reserve added at the end of
 * its list — also when the position already *supplies* that token, which lists the reserve once as a deposit and
 * not yet as a loan (seen on a real wallet: without the second mention the program answers "Invalid account
 * input") — and the reserve's refresh is put before it if the set has none. A position that already owed the
 * token needs nothing added. `alreadyOwed` is the caller's to know (the account's positions).
 * Compute-budget instructions are taken out of both; the caller sets one budget for the whole transaction.
 */
export function chainBorrowThenDeposit(borrowIxs: PlainIx[], depositIxs: PlainIx[], borrowedReserve: string, alreadyOwed: boolean): { borrow: PlainIx[]; deposit: PlainIx[] } {
  const borrow = borrowIxs.filter((i) => i.programId !== COMPUTE_BUDGET);
  const deposit = depositIxs.filter((i) => i.programId !== COMPUTE_BUDGET);
  const at = deposit.findIndex(refreshesObligation);
  if (at < 0) throw new Error("the deposit does not refresh the position");
  const refreshed = deposit.slice(0, at).some((i) => refreshesReserve(i, borrowedReserve));
  if (alreadyOwed) {
    if (!deposit[at].accounts.slice(2).some((a) => a.pubkey === borrowedReserve)) throw new Error("the position is said to owe the token but does not list its reserve");
    if (!refreshed) throw new Error("the deposit lists the borrowed reserve without refreshing it");
    return { borrow, deposit };
  }
  deposit[at] = { ...deposit[at], accounts: [...deposit[at].accounts, { pubkey: borrowedReserve, isSigner: false, isWritable: true }] };
  if (!refreshed) {
    const refresh = borrow.find((i) => refreshesReserve(i, borrowedReserve));
    if (!refresh) throw new Error("the borrow does not refresh the reserve it borrows from");
    deposit.splice(at, 0, refresh);
  }
  return { borrow, deposit };
}
