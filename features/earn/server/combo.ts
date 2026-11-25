/**
 * Buy a token with SOL (or with USDC) and supply it to Kamino's lending market in one transaction: one signature,
 * and both happen or neither does (features/earn/model/combo.ts says why). Paid in USDC it is also the second half of leverage
 * done by hand: borrow USDC against what is supplied, then buy more of the same and supply that too.
 *
 * Steps, each of which can refuse with a sentence a person can act on:
 *  1. the reserve must be on the list and must not be SOL itself (nothing to buy);
 *  2. a quote for the SOL → token swap, on a route kept to few accounts so the deposit still fits;
 *  3. the deposit is built for the least the swap can deliver (its amount after the tolerated slippage), so it
 *     cannot ask for more than arrived; anything the swap delivers above that stays in the wallet;
 *  4. the two sets of instructions are put in one version-0 transaction with both services' lookup tables;
 *  5. it is checked (this wallet pays and is the only signer, it fits) and simulated on chain before it is returned.
 * Our swap fee applies only when SOL is what is paid (it is taken in SOL before the swap); a purchase paid in
 * USDC carries none, including one that buys SOL. The deposit itself carries no fee of ours.
 */
import "server-only";
import { PublicKey, TransactionMessage, VersionedTransaction, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";
import { chainBorrowThenDeposit, decimalUnits, fromKamino, mergeBudget, refuseCombo, signersOf, type PlainIx } from "@/features/earn/model/combo";
import { borrowInstructions, depositInstructions, lendAccount, lendBook } from "./lend/kamino";
import { lookupTables, quote, swapPieces, toInstruction, SOL } from "../../spot/server/swap";
import { tokenLookup } from "../../spot/server/tokens";
import { rpc } from "../../../lib/server/rpc";

export interface ComboRequest {
  wallet: string; reserve: string;
  /** how much of the paying token to spend, and which it is (SOL unless said) */
  sol: number; pay?: "SOL" | "USDC";
  slippageBps?: number;
}
export interface ComboBuilt {
  tx: string; summary: string;
  /** what the wallet pays (in `pay`) and what is supplied at the least, for the confirmation */
  paySol: number; pay: "SOL" | "USDC"; minSupplied: string; expected: string; symbol: string; feeSol: number; bytes: number;
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** a swap route kept to this many accounts leaves room for the deposit and its set-up */
const ROUTE_ACCOUNTS = 24;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** the tokens a purchase can be paid in: their mint, digits, and the least and most one transaction takes */
const PAY = { SOL: { mint: SOL, decimals: 9, min: 0.01, max: 10_000 }, USDC: { mint: USDC, decimals: 6, min: 1, max: 1_000_000 } } as const;

const slippageOf = (bps: number | undefined) => Math.max(10, Math.min(500, Math.round(bps ?? 50)));
const kaminoSet = (what: string, got: { instructions: unknown[] }): PlainIx[] => {
  try { return got.instructions.map(fromKamino); } catch (e) { throw new Error("The " + what + " could not be read: " + String((e as Error).message) + "."); }
};
/** why the two services could not prepare their parts, as a sentence */
function whyNotPrepared(e: unknown): Error {
  const m = String((e as Error).message || e);
  // the keyless swap service allows a few calls every ten seconds, shared by everyone on the site
  if (/busy|429|rate/i.test(m)) return new Error("The swap service is busy. Try again in a few seconds.");
  if (/obligation does not exist|OBLIGATION_NOT_FOUND/i.test(m)) return new Error("There is no position in this market to borrow against yet. Supply first.");
  if (/obligation|kamino|klend/i.test(m)) return new Error("Kamino could not prepare its part: " + m.slice(0, 140));
  return new Error("The steps could not be prepared right now. Nothing was sent.");
}

/**
 * The end every combined transaction shares: both services' lookup tables, one version-0 message, the gate (this
 * wallet pays and is the only signer, it fits), and a simulation on chain. `paid` is what the wallet must hold for
 * it, for the sentence when it does not; `tooLarge` is the sentence when it does not fit.
 */
async function seal(wallet: string, ixs: TransactionInstruction[], plain: PlainIx[], tableAddresses: string[], paid: string, tooLarge: string): Promise<{ tx: string; bytes: number }> {
  const payer = new PublicKey(wallet);
  const [tables, bh] = await Promise.all([
    lookupTables([...new Set(tableAddresses)].filter((a) => ADDRESS.test(a))),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 8000),
  ]).catch(() => { throw new Error("The chain is not answering right now. Nothing was sent."); });
  let bytes: Uint8Array;
  try { bytes = new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: bh.value.blockhash, instructions: ixs }).compileToV0Message(tables)).serialize(); }
  catch { throw new Error(tooLarge); }
  if (bytes.length > 1232) throw new Error(tooLarge);
  const refused = refuseCombo(wallet, payer.toBase58(), signersOf(plain), bytes.length);
  if (refused) throw new Error(refused);

  const tx = Buffer.from(bytes).toString("base64");
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [tx, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 10_000).catch(() => null);
  if (!sim) throw new Error("The transaction could not be checked on chain right now. Nothing was sent.");
  if (sim.value.err) {
    const logs = (sim.value.logs || []).join("\n"), err = JSON.stringify(sim.value.err);
    // a wallet with no SOL at all fails before any program runs: the reason is in the error itself, not the logs
    if (/insufficient lamports/i.test(logs) || /AccountNotFound|InsufficientFunds/i.test(err)) throw new Error("Not enough SOL in the wallet for this and its network fee.");
    // the lending program's own refusals, in its words where they are plain
    if (/BorrowTooLarge|exceeds? .*borrow|LTV|loan.to.value|insufficient collateral/i.test(logs)) throw new Error("That is more than can be borrowed against what is supplied.");
    // the token program's "insufficient funds" is its error 1, and not every route logs it in words
    if (/insufficient funds/i.test(logs) || /"Custom":1[}\]]/.test(err)) throw new Error(paid === "SOL" ? "Not enough SOL in the wallet for this and its network fee." : "The wallet does not seem to hold that much " + paid + ".");
    if (/slippage|0x1771|ExceededSlippage/i.test(logs)) throw new Error("The price moved past the tolerance while this was being built. Try again.");
    const line = [...(sim.value.logs || [])].reverse().find((l) => /Error Message:/.test(l));
    throw new Error(line ? "This would fail on chain: " + line.replace(/^.*Error Message:\s*/, "").slice(0, 160) : "This would fail on chain. Nothing was sent.");
  }
  return { tx, bytes: bytes.length };
}

const TOO_LARGE = "This route is too large to buy and supply in one transaction. Do the two steps separately, or try another size.";

export async function buildBuyAndSupply(r: ComboRequest): Promise<ComboBuilt> {
  if (!ADDRESS.test(r.wallet)) throw new Error("Connect a wallet first.");
  const pay = r.pay === "USDC" ? "USDC" : "SOL", paid = PAY[pay];
  if (!(r.sol > 0) || !Number.isFinite(r.sol)) throw new Error("Enter how much " + pay + " to spend.");
  if (r.sol < paid.min) throw new Error("The least this does is " + paid.min + " " + pay + ".");
  if (r.sol > paid.max) throw new Error("That is more than this does in one transaction.");
  const book = await lendBook();
  const reserve = book.reserves.find((x) => x.id === r.reserve);
  if (!reserve) throw new Error("That market is not on the list.");
  if (reserve.mint === paid.mint) throw new Error(pay + " is supplied directly: there is nothing to buy first.");
  const token = (await tokenLookup(reserve.mint).catch(() => ({ token: null }))).token;
  if (!token) throw new Error("The token's details are not available right now. Try again in a moment.");

  const units = BigInt(Math.round(r.sol * 10 ** paid.decimals));   // in the paying token's smallest unit
  const q = await quote(paid.mint, reserve.mint, units.toString(), slippageOf(r.slippageBps), ROUTE_ACCOUNTS).catch((e) => { throw noQuote(e, pay, reserve.symbol); });
  const min = q.otherAmountThreshold;
  if (!/^\d+$/.test(min) || BigInt(min) <= 0n) throw new Error("That is too little to buy anything.");
  const minText = decimalUnits(min, token.decimals), expected = decimalUnits(q.outAmount, token.decimals);

  const [pieces, dep] = await Promise.all([swapPieces(q, r.wallet), depositInstructions(r.wallet, reserve.market, reserve.id, minText)]).catch((e) => { throw whyNotPrepared(e); });
  const { budget, rest } = mergeBudget(pieces.budget as PlainIx[], kaminoSet("deposit", dep));
  const swap = pieces.body as PlainIx[];
  const feeIx: TransactionInstruction[] = q.fee && q.fee.lamports > 0 && q.fee.side === "buy" ? [SystemProgram.transfer({ fromPubkey: new PublicKey(r.wallet), toPubkey: new PublicKey(q.fee.treasury), lamports: q.fee.lamports })] : [];
  const sealed = await seal(r.wallet, [...budget.map(toInstruction), ...feeIx, ...swap.map(toInstruction), ...rest.map(toInstruction)], [...budget, ...swap, ...rest], [...pieces.tables, ...Object.keys(dep.lutsByAddress)], pay, TOO_LARGE);
  return {
    ...sealed, symbol: reserve.symbol, paySol: r.sol, pay, minSupplied: minText, expected, feeSol: q.fee?.side === "buy" ? (q.fee.lamports || 0) / 1e9 : 0,
    summary: "Buy " + reserve.symbol + " with " + r.sol + " " + pay + " and supply at least " + minText + " " + reserve.symbol,
  };
}
const noQuote = (e: unknown, from: string, to: string) => { const m = String((e as Error).message || e); return new Error(/no route|could not find/i.test(m) ? "No route from " + from + " to " + to + " small enough to combine with a deposit." : /busy|429|rate/i.test(m) ? "The swap service is busy. Try again in a few seconds." : "No quote right now. Try again."); };

// --- leverage in one transaction ---------------------------------------------------------------------------------

export interface LeverageRequest { wallet: string; /** the reserve to hold more of */ reserve: string; /** USDC to borrow and spend */ usdc: number; slippageBps?: number }
export interface LeverageBuilt { tx: string; bytes: number; summary: string; symbol: string; borrowed: number; minSupplied: string; expected: string }
/** the compute a borrow and its refreshes are given on top of the swap's and the deposit's */
const BORROW_UNITS = 350_000;
/** a route for the swap in the middle of three steps has to be shorter still */
const LEVERAGE_ROUTE_ACCOUNTS = 18;

/**
 * Borrow USDC against what is already supplied, buy the reserve's token with it and supply that too — one
 * transaction, so there is no moment of holding a loan with nothing bought, and if any step fails none happened.
 *
 * It needs a position that already exists in that market (Kamino's API prepares a borrow only for one), and the
 * loan has to fit what the existing collateral allows: this does not borrow against what it is about to buy
 * (that takes a flash loan). The two sets of instructions come from Kamino and are chained by features/earn/model/combo.ts; the
 * swap in the middle spends exactly what was borrowed and the deposit is sized to the least it can deliver.
 * No fee of ours: our swap fee is taken on SOL, and no SOL is swapped here.
 */
export async function buildLeverage(r: LeverageRequest): Promise<LeverageBuilt> {
  if (!ADDRESS.test(r.wallet)) throw new Error("Connect a wallet first.");
  if (!(r.usdc > 0) || !Number.isFinite(r.usdc)) throw new Error("Enter how much USDC to borrow.");
  if (r.usdc < PAY.USDC.min) throw new Error("The least this does is " + PAY.USDC.min + " USDC.");
  if (r.usdc > PAY.USDC.max) throw new Error("That is more than this does in one transaction.");
  const book = await lendBook();
  const reserve = book.reserves.find((x) => x.id === r.reserve);
  if (!reserve) throw new Error("That market is not on the list.");
  if (reserve.mint === USDC) throw new Error("Borrowing USDC to buy USDC does nothing.");
  if (!(reserve.maxLtv > 0)) throw new Error(reserve.symbol + " does not count as collateral in this market, so more of it adds no borrowing room.");
  const usdcReserve = book.reserves.find((x) => x.mint === USDC && x.market === reserve.market);
  if (!usdcReserve) throw new Error("This market does not lend USDC.");
  const token = (await tokenLookup(reserve.mint).catch(() => ({ token: null }))).token;
  if (!token) throw new Error("The token's details are not available right now. Try again in a moment.");

  const units = BigInt(Math.round(r.usdc * 1e6));
  const amount = decimalUnits(units.toString(), 6);
  const q = await quote(USDC, reserve.mint, units.toString(), slippageOf(r.slippageBps), LEVERAGE_ROUTE_ACCOUNTS).catch((e) => { throw noQuote(e, "USDC", reserve.symbol); });
  const min = q.otherAmountThreshold;
  if (!/^\d+$/.test(min) || BigInt(min) <= 0n) throw new Error("That is too little to buy anything.");
  const minText = decimalUnits(min, token.decimals), expected = decimalUnits(q.outAmount, token.decimals);

  const [pieces, bor, dep, account] = await Promise.all([
    swapPieces(q, r.wallet), borrowInstructions(r.wallet, reserve.market, usdcReserve.id, amount), depositInstructions(r.wallet, reserve.market, reserve.id, minText), lendAccount(r.wallet),
  ]).catch((e) => { throw whyNotPrepared(e); });
  // whether the position owes USDC already decides how the two sets are joined (features/earn/model/combo.ts)
  const owesUsdc = account.positions.some((p) => p.side === "borrowed" && p.id === usdcReserve.id);
  let chained: { borrow: PlainIx[]; deposit: PlainIx[] };
  try { chained = chainBorrowThenDeposit(kaminoSet("borrow", bor), kaminoSet("deposit", dep), usdcReserve.id, owesUsdc); }
  catch (e) { throw new Error("These steps cannot be put in one transaction for this position (" + String((e as Error).message) + "). Use the two-step way."); }
  const { budget } = mergeBudget(pieces.budget as PlainIx[], [], BORROW_UNITS);
  const swap = pieces.body as PlainIx[];
  const plain = [...budget, ...chained.borrow, ...swap, ...chained.deposit];
  const sealed = await seal(r.wallet, plain.map(toInstruction), plain, [...pieces.tables, ...Object.keys(bor.lutsByAddress), ...Object.keys(dep.lutsByAddress)], "USDC",
    "Borrowing, buying and supplying do not fit in one transaction on this route. Use the two-step way, or try another size.");
  return {
    ...sealed, symbol: reserve.symbol, borrowed: r.usdc, minSupplied: minText, expected,
    summary: "Borrow " + amount + " USDC, buy " + reserve.symbol + " with it and supply at least " + minText + " " + reserve.symbol,
  };
}
