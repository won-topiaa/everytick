/**
 * Atomic execution: several legs on several venues, signed once, landing together or not at all.
 *
 * A Solana transaction is atomic, so legs that fit in one are simply put in one (features/earn/server/combo.ts
 * proved this for a swap and a deposit). Legs that do not fit together go into up to five transactions sent as one
 * Jito bundle: the block engine runs them in order in one block and drops all of them if any fails. The tip that
 * pays for the bundle is the last instruction of the last transaction, so it is only ever paid when everything
 * before it succeeded; a dropped bundle costs nothing, not even the network fee.
 *
 * This file needs no network: the caller passes `measure`, which compiles a transaction with the real lookup
 * tables and says how many bytes it is (or null when it does not compile). The server does that; the tests pass a
 * stand-in.
 */
import { COMPUTE_BUDGET, MAX_UNITS, signersOf, unitLimit, type PlainIx } from "../../earn/model/combo.ts";

export const SYSTEM = "11111111111111111111111111111111";
/** the largest transaction the network carries */
export const TX_BYTES = 1232;
/** the most transactions one Jito bundle may carry */
export const BUNDLE_MAX = 5;
/** the least tip we offer for a bundle (Jito takes 1,000 lamports; this clears the usual floor) */
export const TIP_MIN = 10_000;
/** compute a transaction spends beyond its legs' own (budget instructions, the tip transfer) */
const OVERHEAD_UNITS = 5_000;

export interface Leg {
  id: string;
  /** the venue, for the ticket ("Jupiter", "Kamino", "Hylo", "Phoenix") */
  venue: string;
  /** what it does, in words ("Buy xSOL with 500 USDC") */
  what: string;
  /** its instructions, budget instructions included or not (they are taken out and merged) */
  ixs: PlainIx[];
  /** the lookup tables its instructions are written against */
  tables: string[];
  /** compute it needs */
  units: number;
  /** a token this leg leaves in the wallet, and the least of it (raw units, after slippage) */
  gives?: { mint: string; min: string };
  /** a token this leg spends that an earlier leg gives */
  needs?: { mint: string; amount: string };
  /** a leg that must be a transaction of its own (a venue that builds the whole transaction itself) */
  alone?: boolean;
}

export interface PackedTx { legs: string[]; ixs: PlainIx[]; tables: string[]; bytes: number; units: number; tip: number }
export interface Packed { mode: "single" | "bundle"; txs: PackedTx[] }

export class Refusal extends Error {}

/**
 * The legs in an order that works: a leg that spends a token comes after the leg that gives it. Otherwise the
 * order asked for is kept. Steps that depend on each other in a circle cannot be ordered and are refused.
 */
export function order(legs: Leg[]): Leg[] {
  const ids = new Set<string>();
  for (const l of legs) { if (ids.has(l.id)) throw new Refusal("Two steps have the same name."); ids.add(l.id); }
  const before = new Map<string, Set<string>>(legs.map((l) => [l.id, new Set<string>()]));
  for (const l of legs) {
    if (!l.needs) continue;
    const givers = legs.filter((g) => g !== l && g.gives?.mint === l.needs!.mint);
    for (const g of givers) before.get(l.id)!.add(g.id);
  }
  const out: Leg[] = [], done = new Set<string>();
  while (out.length < legs.length) {
    const next = legs.find((l) => !done.has(l.id) && [...before.get(l.id)!].every((id) => done.has(id)));
    if (!next) throw new Refusal("These steps depend on each other in a circle, so they cannot run in any order.");
    out.push(next); done.add(next.id);
  }
  return out;
}

/** The amount a leg spends is the least the leg before it can deliver: never more than can have arrived. */
export function spendsNoMore(legs: Leg[]): string | null {
  for (const l of legs) {
    if (!l.needs) continue;
    const giver = legs.find((g) => g.gives?.mint === l.needs!.mint);
    if (giver && BigInt(l.needs.amount) > BigInt(giver.gives!.min)) return `"${l.what}" spends more than "${giver.what}" is sure to deliver.`;
  }
  return null;
}

const b64 = (b: Buffer) => b.toString("base64");
const raw = (ix: PlainIx) => Buffer.from(ix.data, "base64");
export function limitIx(units: number): PlainIx { const d = Buffer.alloc(5); d[0] = 2; d.writeUInt32LE(units, 1); return { programId: COMPUTE_BUDGET, accounts: [], data: b64(d) }; }
export function priceIx(microLamports: bigint): PlainIx { const d = Buffer.alloc(9); d[0] = 3; d.writeBigUInt64LE(microLamports, 1); return { programId: COMPUTE_BUDGET, accounts: [], data: b64(d) }; }
/** the price per compute unit a budget instruction sets, or null */
export function unitPrice(ix: PlainIx): bigint | null {
  if (ix.programId !== COMPUTE_BUDGET) return null;
  const d = raw(ix);
  return d.length === 9 && d[0] === 3 ? d.readBigUInt64LE(1) : null;
}
/** a plain SOL transfer (System program, instruction 2) */
export function transferIx(from: string, to: string, lamports: number): PlainIx {
  const d = Buffer.alloc(12); d.writeUInt32LE(2, 0); d.writeBigUInt64LE(BigInt(lamports), 4);
  return { programId: SYSTEM, accounts: [{ pubkey: from, isSigner: true, isWritable: true }, { pubkey: to, isSigner: false, isWritable: true }], data: b64(d) };
}

/** One transaction's instructions: one compute limit for all its legs, the highest price any of them asked, the legs, the tip. */
export function assemble(legs: Leg[], wallet: string, tip?: { to: string; lamports: number }): { ixs: PlainIx[]; units: number; tables: string[] } {
  const units = Math.min(MAX_UNITS, legs.reduce((s, l) => s + Math.max(0, l.units), 0) + OVERHEAD_UNITS);
  const price = legs.flatMap((l) => l.ixs).map(unitPrice).filter((p): p is bigint => p != null).reduce((a, b) => (b > a ? b : a), 0n);
  const body = legs.flatMap((l) => l.ixs.filter((i) => i.programId !== COMPUTE_BUDGET));
  const ixs = [limitIx(units), ...(price > 0n ? [priceIx(price)] : []), ...body, ...(tip ? [transferIx(wallet, tip.to, tip.lamports)] : [])];
  return { ixs, units, tables: [...new Set(legs.flatMap((l) => l.tables))] };
}

/**
 * Why a transaction must not go to the wallet, or null: it must be this wallet's alone (the only signer) and fit.
 * Every transaction of a bundle passes this on its own.
 */
export function refuseTx(wallet: string, ixs: PlainIx[], bytes: number | null): string | null {
  const signers = signersOf(ixs);
  if (signers.some((s) => s !== wallet)) return "A step asks for a signature other than this wallet's.";
  if (bytes == null || bytes > TX_BYTES) return "A step is too large for a transaction even on its own.";
  return null;
}

/**
 * The legs, in order, packed into as few transactions as fit (greedy: each leg joins the transaction before it when
 * the two still fit, else starts the next). One transaction goes as it is; two to five go as a bundle with the tip
 * in the last; more are refused, because a bundle cannot be split without losing "all or nothing".
 */
export function pack(legs: Leg[], wallet: string, measure: (ixs: PlainIx[], tables: string[]) => number | null, tip: { to: string; lamports: number }): Packed {
  const ordered = order(legs);
  const why = spendsNoMore(ordered); if (why) throw new Refusal(why);
  const fits = (group: Leg[], withTip: boolean) => {
    if (group.reduce((s, l) => s + l.units, 0) + OVERHEAD_UNITS > MAX_UNITS) return null;
    const a = assemble(group, wallet, withTip ? tip : undefined);
    const bytes = measure(a.ixs, a.tables);
    return bytes != null && bytes <= TX_BYTES ? { ...a, bytes } : null;
  };
  const groups: Leg[][] = [];
  for (const l of ordered) {
    const last = groups[groups.length - 1];
    if (last && !l.alone && !last.some((x) => x.alone) && fits([...last, l], false)) last.push(l);
    else {
      const alone = fits([l], false);
      if (!alone) { const r = refuseTx(wallet, assemble([l], wallet).ixs, null); throw new Refusal(`"${l.what}" ${r ? "is too large for a transaction even on its own." : "cannot be built into a transaction."}`); }
      groups.push([l]);
    }
  }
  const seal = (g: Leg[], withTip: boolean): PackedTx => {
    const f = fits(g, withTip)!;
    const refused = refuseTx(wallet, f.ixs, f.bytes); if (refused) throw new Refusal(refused);
    return { legs: g.map((l) => l.id), ixs: f.ixs, tables: f.tables, bytes: f.bytes, units: f.units, tip: withTip ? tip.lamports : 0 };
  };
  if (groups.length === 1) return { mode: "single", txs: [seal(groups[0], false)] };
  // The tip goes last, inside a transaction that does something (Jito: a tip in a transaction of its own is more
  // exposed when a leader's block is dropped and its transactions replayed one by one). When the last transaction has
  // no room, its last leg moves to a new one with the tip; only a lone leg too large for the tip leaves it on its own.
  const tail = groups[groups.length - 1];
  if (!fits(tail, true) && tail.length > 1 && !tail.some((l) => l.alone) && fits([tail[tail.length - 1]], true)) groups.push([tail.pop()!]);
  const lastFits = !!fits(groups[groups.length - 1], true) && !groups[groups.length - 1].some((l) => l.alone);
  const count = groups.length + (lastFits ? 0 : 1);
  if (count > BUNDLE_MAX) throw new Refusal(`This takes ${count} transactions; at most ${BUNDLE_MAX} can be made to land together. Split it into two goes.`);
  const txs = groups.map((g, i) => seal(g, lastFits && i === groups.length - 1));
  if (!lastFits) {
    const t = assemble([], wallet, tip), bytes = measure(t.ixs, []);
    if (bytes == null || bytes > TX_BYTES) throw new Refusal("The bundle's tip could not be built.");
    txs.push({ legs: [], ixs: t.ixs, tables: [], bytes, units: t.units, tip: tip.lamports });
  }
  return { mode: "bundle", txs };
}

/** The tip to offer: the block engine's recent median landed tip, never under the floor, never over 0.01 SOL. */
export function tipFor(medianLamports: number | null): number {
  const m = Number.isFinite(medianLamports) && medianLamports! > 0 ? Math.ceil(medianLamports!) : 0;
  return Math.min(10_000_000, Math.max(TIP_MIN, m));
}

/** The legs' compute limits as their builders set them (for a leg built by someone else). */
export const legUnits = (ixs: PlainIx[], fallback = 200_000) => ixs.map(unitLimit).find((u): u is number => u != null) ?? fallback;

export interface BundleReceipt { bundle_id: string; slot: number; transactions: string[]; confirmation_status?: string; confirmationStatus?: string; err?: unknown }

/** Historical responses can also contain lookup errors. Only a successful confirmed receipt settles a plan. */
export function confirmedBundle(row: BundleReceipt | undefined, id: string) {
  if (!row || row.bundle_id !== id || !(row.slot > 0) || !Array.isArray(row.transactions) || !row.transactions.length) return false;
  const ok = row.err === null || (typeof row.err === "object" && row.err !== null && Object.keys(row.err).length === 1 && "Ok" in row.err && row.err.Ok === null);
  return ok && ["confirmed", "finalized"].includes(row.confirmation_status || row.confirmationStatus || "");
}
