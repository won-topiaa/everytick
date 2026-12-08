/**
 * Everything the Earn block lists, from each source on its own: Kamino's market and vaults, Jupiter Lend's Earn,
 * Jupiter's curated vaults and the stake pools. One that does not answer leaves its own tab empty; the others still show.
 * And a wallet's positions across all of them.
 */
import "server-only";
import { rpc } from "../../../../lib/server/rpc";
import { obligationPositions, readObligations, lendBook, lendBuild } from "./kamino";
import { jupEarnBook, jupEarnBuild } from "./jupiter";
import { stakeBook, stakeBuild } from "./stake";
import { jupVaultBook, jupVaultBuild } from "./jvault";
import { hyloBook, hyloBuild } from "./hylo";
import type { EarnAccountSnapshot, LendBook, LendBuilt, LendPosition, LendRequest } from "@/features/earn/model/lend";
import { iconUrlFor, learnIcons } from "@/features/spot/server/tokens";
import { icon } from "@/features/spot/server/icons";

/**
 * The Earn board's rates. Read from Kamino, Jupiter and the stake pools, which took 0.7 to 2.8 s a time and were
 * read again for every visitor (owner, 16 Nov: "Earn is too slow"). Rates move slowly: the last book is answered at
 * once while a newer one is read behind it, and it is kept fresh every minute so the first visitor waits for none.
 */
const kept = (globalThis as unknown as { __etEarnBook?: { at: number; book: LendBook; inflight: Promise<LendBook> | null } }).__etEarnBook ??= { at: 0, book: { reserves: [], vaults: [], jup: [], jvaults: [], stake: [], hylo: [], at: 0 } as unknown as LendBook, inflight: null };
const hasRows = (b: LendBook) => !!(b.reserves.length || b.vaults.length || b.jup.length || b.jvaults.length || b.stake.length || b.hylo?.length);
export function earnBook(): Promise<LendBook> {
  const fresh = Date.now() - kept.at < 20_000;
  if (fresh && hasRows(kept.book)) return Promise.resolve(kept.book);
  kept.inflight ??= readBook().then((b) => { if (hasRows(b)) { kept.book = b; kept.at = Date.now(); void warmIcons(b); } return b; }).finally(() => { kept.inflight = null; });
  if (hasRows(kept.book)) { void kept.inflight.catch(() => undefined); return Promise.resolve(kept.book); }
  return kept.inflight;
}
// kept warm where the Earn board is served from: the worker (nginx sends /api/worker/ there), not the web process
if (process.env.ET_ROLE !== "web" && !(globalThis as { __etEarnWarm?: boolean }).__etEarnWarm) {
  (globalThis as { __etEarnWarm?: boolean }).__etEarnWarm = true;
  setTimeout(() => { void earnBook().catch(() => undefined); setInterval(() => { void earnBook().catch(() => undefined); }, 60_000).unref?.(); }, 10_000).unref?.();
}

/**
 * The board draws about 40 logos at once, and a logo the store had not fetched yet took up to 5 s (a gateway each
 * time). They are fetched here, one at a time behind the book, so a visitor's browser only reads files from disk.
 */
let warming = false;
async function warmIcons(b: LendBook) {
  if (warming) return; warming = true;
  try {
    const mints = [...b.reserves, ...b.vaults, ...b.jup, ...b.jvaults, ...b.stake, ...(b.hylo || [])].map((r) => (r as { mint?: string }).mint || "").filter(Boolean);
    await learnIcons(mints).catch(() => 0);
    for (const m of new Set(mints)) { const u = iconUrlFor(m); if (u) await icon(u).catch(() => null); }
  } finally { warming = false; }
}

async function readBook(): Promise<LendBook> {
  // the stake pools' rates come from a large list read once an hour: the first read is not waited for past 5 s
  const late = new Promise<[]>((ok) => setTimeout(() => ok([]), 5000));
  const [k, jup, jvaults, stake, hylo] = await Promise.all([lendBook().catch(() => null), jupEarnBook().catch(() => []), jupVaultBook().catch(() => []), Promise.race([stakeBook().catch(() => []), late]), hyloBook().catch(() => [])]);
  // Kamino publishes supplied token units and USD value in the same reserve snapshot.
  // Use the value per unit of that exact mint when the spot quote for an LST is missing.
  const reservePrices = new Map(k?.reserves.map(r => [r.mint, r.unitPriceUsd]));
  const pricedStake = stake.map(pool => pool.price > 0 ? pool : { ...pool, price: reservePrices.get(pool.mint) ?? 0 });
  const book = { reserves: k?.reserves || [], vaults: k?.vaults || [], jup, jvaults, stake: pricedStake, hylo, at: Date.now() };
  // the rows' logos come from our icon store; mints it has never seen are learned in the background (tokens.ts)
  void learnIcons([...book.reserves, ...book.vaults, ...book.jup, ...book.jvaults, ...book.stake, ...book.hylo].map((r) => (r as { mint?: string }).mint || "")).catch(() => 0);
  return book;
}

export function earnBuild(r: LendRequest): Promise<LendBuilt> {
  if (r.kind === "jup") return jupEarnBuild(r);
  if (r.kind === "stake") return stakeBuild(r);
  if (r.kind === "jvault") return jupVaultBuild(r);
  if (r.kind === "hylo") return hyloBuild(r);
  return lendBuild(r);
}

type TokenBalance = { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null; amount: string; decimals: number } } } } } };
async function receipts(owner: string, programId: string) {
  const held = await rpc<{ value: TokenBalance[] }>("getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }], 8000);
  const amounts = new Map<string, number>();
  for (const a of held.value) {
    const { mint, tokenAmount } = a.account.data.parsed.info;
    const amount = tokenAmount.uiAmount ?? Number(tokenAmount.amount) / 10 ** tokenAmount.decimals;
    if (!mint || !Number.isFinite(amount) || amount < 0) throw Error("Invalid token balance");
    if (amount) amounts.set(mint, (amounts.get(mint) ?? 0) + amount);
  }
  return amounts;
}

// A standby may temporarily have no local protocol registry or no receipt prices. Only the
// public market catalogue is shared across regions. Wallet reads stay on this worker.
const receiptGroups = ["vaults", "jup", "jvaults", "stake", "hylo"] as const;
let reference: LendBook | null = null;
let checkingReference: Promise<LendBook | null> | null = null;
let nextReferenceCheck = 0;

async function referenceBook() {
  const now = Date.now();
  if (now >= nextReferenceCheck && !checkingReference) {
    nextReferenceCheck = now + 10_000;
    checkingReference = (async () => {
      try {
        const res = await fetch("https://everytick.xyz/api/worker/lend/markets", { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(4500) });
        if (res.ok) {
          const book: LendBook = await res.json();
          if (Number.isFinite(book.at) && book.at <= Date.now() + 5000 && receiptGroups.every(key => Array.isArray(book[key]))) {
            reference = book;
            nextReferenceCheck = Date.now() + 20_000;
          }
        }
      } catch { /* An unavailable reference leaves the missing source visible. */ }
      return reference;
    })().finally(() => { checkingReference = null; });
  }
  if (checkingReference) await checkingReference;
  return reference && Date.now() - reference.at < 120_000 ? reference : null;
}

function receiptPrice(row: LendBook["stake" | "vaults" | "hylo" | "jup" | "jvaults"][number]) {
  return row.kind === "jvault" ? row.sharePrice : row.price;
}

function fillReceiptPrices<T extends LendBook["stake" | "vaults" | "hylo" | "jup" | "jvaults"][number]>(local: T[], published: T[]): T[] {
  if (!local.length) return published;
  return local.map(row => {
    if (receiptPrice(row) > 0) return row;
    return published.find(other => other.id === row.id && other.mint === row.mint && receiptPrice(other) > 0) ?? row;
  });
}

async function accountBook(local: LendBook, held: Map<string, number>) {
  if (!held.size) return local;
  const missing = receiptGroups.some(key => !local[key].length || local[key].some(row =>
    held.has("shareMint" in row ? row.shareMint : row.mint) && !(receiptPrice(row) > 0)));
  if (!missing) return local;
  const published = await referenceBook();
  if (!published) return local;
  return { ...local, vaults: fillReceiptPrices(local.vaults, published.vaults), jup: fillReceiptPrices(local.jup, published.jup),
    jvaults: fillReceiptPrices(local.jvaults, published.jvaults), stake: fillReceiptPrices(local.stake, published.stake), hylo: fillReceiptPrices(local.hylo, published.hylo) };
}

export async function earnAccount(owner: string): Promise<EarnAccountSnapshot> {
  const [local, obligations, spl, token2022] = await Promise.all([
    earnBook(), readObligations(owner).catch(() => null),
    receipts(owner, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").catch(() => null),
    receipts(owner, "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb").catch(() => null),
  ]);
  const unavailable: string[] = [];
  let loans = null;
  try { if (obligations) loans = obligationPositions(obligations, local.reserves); }
  catch { /* A malformed obligation cannot confirm an empty balance. */ }
  if (!loans && !spl && !token2022) throw Error("Earn balances unavailable");
  if (!loans) unavailable.push("Kamino lending");
  if (!spl) unavailable.push("SPL balances");
  if (!token2022) unavailable.push("Token-2022 balances");
  const have = new Map(spl);
  for (const [mint, n] of token2022 ?? []) have.set(mint, (have.get(mint) ?? 0) + n);
  const book = await accountBook(local, have);
  if (have.size) {
    for (const [name, rows] of [["Kamino vaults", book.vaults], ["Jupiter Earn", book.jup], ["Jupiter vaults", book.jvaults], ["Stake pools", book.stake], ["Hylo", book.hylo]] as const) {
      if (!rows.length) unavailable.push(name);
    }
  }
  const more: LendPosition[] = [];
  for (const p of book.vaults) {
    const n = have.get(p.shareMint);
    if (n) { const amount = n * p.tokensPerShare; more.push({ kind: "vault", id: p.id, symbol: p.symbol, side: "vault", amount, usd: amount * p.price, apy: p.apy }); }
  }
  for (const p of book.jup) { const n = have.get(p.shareMint); if (n) { const amount = n * p.assetsPerShare; more.push({ kind: "jup", id: p.id, symbol: p.symbol, side: "vault", amount, usd: amount * p.price, apy: p.apy }); } }
  const mintPrice = new Map<string, number>();
  for (const r of book.reserves) if (r.unitPriceUsd && r.unitPriceUsd > 0) mintPrice.set(r.mint, r.unitPriceUsd);
  for (const r of book.vaults) if (r.price > 0 && !mintPrice.has(r.mint)) mintPrice.set(r.mint, r.price);
  for (const r of book.jup) if (r.price > 0 && !mintPrice.has(r.mint)) mintPrice.set(r.mint, r.price);
  for (const r of book.stake) if (r.price > 0 && !mintPrice.has(r.mint)) mintPrice.set(r.mint, r.price);
  // a curated vault's shares are worth the share price in the vault's underlying token; price USD tokens at 1 and others from reserve/vault quotes
  for (const v of book.jvaults) { const n = have.get(v.shareMint); if (n) { const amount = n * v.sharePrice; const unitUsd = /USD/.test(v.symbol) ? 1 : (mintPrice.get(v.mint) ?? 0); more.push({ kind: "jvault", id: v.id, symbol: v.symbol, side: "vault", amount, usd: amount * unitUsd, apy: v.apy }); } }
  for (const p of book.stake) { const n = have.get(p.mint); if (n) more.push({ kind: "stake", id: p.id, symbol: p.symbol, side: "vault", amount: n, usd: n * p.price, apy: p.apy }); }
  // Hylo's tokens in the wallet at the protocol's own price (an earn pool share is shown in dollars)
  for (const t of book.hylo) { const n = have.get(t.mint); if (n) more.push({ kind: "hylo", id: t.id, symbol: t.symbol, side: "vault", amount: t.role === "earn" ? n * t.price : n, usd: n * t.price, apy: t.apy }); }
  const positionsComplete = unavailable.length === 0;
  if (more.some(p => !(p.usd > 0) || !Number.isFinite(p.usd))) unavailable.push("Receipt prices");
  return { owner, unavailable, positionsComplete, positions: [...(loans?.positions ?? []), ...more],
    suppliedUsd: unavailable.length || !loans ? null : loans.suppliedUsd + more.reduce((sum, p) => sum + p.usd, 0),
    borrowedUsd: loans?.borrowedUsd ?? null, ltv: loans?.ltv ?? null, liquidationLtv: loans?.liquidationLtv ?? null };
}
