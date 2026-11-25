/**
 * The house's ledger and its numbers (features/house/model/house.ts): the treasury's transactions read from the
 * chain every 30 s into one table, and Phoenix's builder account read for what has accrued there.
 *
 *   house_fees(sig, at, wallet, kind, lamports, usd, notional_usd)   one row per fee that reached the treasury
 *
 * A row is written once, from the transaction itself; the dollar value is SOL's price when the row was read (within
 * 30 s of the fee for anything new; at the first reading for the history before it). Nothing here is estimated
 * except the trade size, which is the fee divided by its rate and is labelled so.
 */
import "server-only";
import { db } from "@/features/points/server/db";
import { rpc } from "@/lib/server/rpc";
import { solUsd } from "@/features/spot/server/tokentape";
import { shared } from "@/lib/server/shared";
import { builderFeeBps, builderPubkey } from "@/features/perps/server/builder";
import { traderFromChain } from "@/features/perps/server/traderchain";
import { QUOTE_LOTS_PER_USD } from "@/features/perps/model/traderchain";
import { readFee, sum, type FeeRow, type HouseNumbers } from "@/features/house/model/house";
import { season, POINTS_PER_FEE_USD, type PaidFee } from "@/features/house/model/points";
import { routedFills } from "@/features/house/server/routed";

/** Season 1 begins here (POINTS_SEASON_START, ISO; by default the start of the closed alpha, so testers' fees count). */
const SEASON_START = () => { const t = Date.parse(process.env.POINTS_SEASON_START || "2026-11-01T00:00:00Z"); return Number.isFinite(t) ? t : 0; };

export const TREASURY = (process.env.SWAP_TREASURY_PUBKEY || process.env.EVERYTICK_BUILDER_PUBKEY || "").trim();
const RATES = () => ({ swapBps: Number(process.env.SWAP_FEE_BPS || 70), venueBps: Number(process.env.VENUE_FEE_BPS || 2) });

function table() {
  const d = db();
  d.exec(`CREATE TABLE IF NOT EXISTS house_fees (sig TEXT PRIMARY KEY, at INTEGER NOT NULL, wallet TEXT NOT NULL, kind TEXT NOT NULL, lamports INTEGER NOT NULL, usd REAL NOT NULL, notional_usd REAL);
    CREATE INDEX IF NOT EXISTS house_fees_at ON house_fees(at);
    CREATE TABLE IF NOT EXISTS house_seen (sig TEXT PRIMARY KEY);`);
  return d;
}

const state = shared("houseIndex", () => ({ busy: false, lastRun: 0, lastError: null as string | null, phoenix: null as { feesUsd: number; bps: number; at: number } | null }));

/** New treasury transactions since the newest one already read (all of them the first time, 1,000 a page). */
async function index() {
  if (!TREASURY || state.busy) return;
  state.busy = true;
  try {
    const d = table();
    const known = d.prepare("SELECT 1 FROM house_seen WHERE sig = ?");
    const fresh: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 20; page++) {
      const list = await rpc<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [TREASURY, { limit: 1000, ...(before ? { before } : {}) }], 15_000);
      let stop = false;
      for (const s of list) { if (known.get(s.signature)) { stop = true; break; } fresh.push(s.signature); }
      if (stop || list.length < 1000) break;
      before = list[list.length - 1].signature;
    }
    const sol = solUsd();
    const put = d.prepare("INSERT OR IGNORE INTO house_fees (sig, at, wallet, kind, lamports, usd, notional_usd) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const seen = d.prepare("INSERT OR IGNORE INTO house_seen (sig) VALUES (?)");
    // oldest first, so a run cut short leaves no hole behind a newer one already marked seen
    for (const sig of fresh.reverse()) {
      if (!(sol > 0)) break;
      const tx = await rpc("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }], 15_000).catch(() => undefined);
      if (tx === undefined) break;
      const row = tx ? readFee(tx, TREASURY, sol, RATES()) : null;
      if (row) put.run(row.sig, row.at, row.wallet, row.kind, row.lamports, row.usd, row.notionalUsd);
      seen.run(sig);
    }
    state.lastError = null;
  } catch (e) { state.lastError = String((e as Error).message).slice(0, 120); }
  finally { state.busy = false; state.lastRun = Date.now(); }
}

/**
 * What Phoenix's builder account holds: the fees it has taken, in dollars. The fee collector is the builder's own
 * trader account (subaccount 0); its collateral is read from chain through our own node, in quote lots (1e6 a dollar).
 */
async function phoenix() {
  const who = builderPubkey();
  if (!who) return;
  try {
    const st = await traderFromChain(who, [0]);
    const sub = st.snapshot.subaccounts.find((s) => s.subaccountIndex === 0);
    const usd = sub ? Number(sub.collateral) / QUOTE_LOTS_PER_USD : 0;
    if (Number.isFinite(usd)) state.phoenix = { feesUsd: Math.max(0, usd), bps: (await builderFeeBps()) ?? 2, at: Date.now() };
  } catch { /* the last reading stands */ }
}

shared("houseLoop", () => { const go = () => { void index(); void phoenix(); }; setTimeout(go, 5000); return setInterval(go, 30_000); });

export interface HouseAnswer extends HouseNumbers { treasury: string | null; treasurySol: number | null; readAt: number; since: number | null; note: string | null;
  points: { season: 1; start: number; perFeeUsd: number; issued: number; wallets: number } }

/** Every fee a wallet has paid us: the treasury's rows, and our builder fee on its Phoenix taker fills sent through us. */
function paid(rows: FeeRow[], bps: number): PaidFee[] {
  const out: PaidFee[] = rows.map((r) => ({ wallet: r.wallet, at: r.at, feeUsd: r.usd, kind: r.kind }));
  for (const f of routedFills()) out.push({ wallet: f.wallet, at: f.at * 1000, feeUsd: f.notionalUsd * (bps / 10_000), kind: "perps-phoenix" });
  return out;
}
const rowsNow = () => (TREASURY ? (table().prepare("SELECT sig, at, wallet, kind, lamports, usd, notional_usd AS notionalUsd FROM house_fees ORDER BY at").all() as unknown as FeeRow[]) : []);

/** One wallet's part: what it paid, by product, and where it stands this season. */
export function houseWallet(wallet: string) {
  const fees = paid(rowsNow(), state.phoenix?.bps ?? 2).filter((f) => f.wallet === wallet);
  const board = season(paid(rowsNow(), state.phoenix?.bps ?? 2), SEASON_START(), Date.now(), 0);
  const by: Record<string, number> = {};
  for (const f of fees) by[f.kind] = (by[f.kind] || 0) + f.feeUsd;
  return { wallet, feesUsd: fees.reduce((s, f) => s + f.feeUsd, 0), byKind: by, trades: fees.length, points: board.of.get(wallet) ?? null, of: board.wallets };
}
let kept: { at: number; answer: HouseAnswer } | null = null;

export async function house(): Promise<HouseAnswer> {
  if (kept && Date.now() - kept.at < 5000) return kept.answer;
  const rows = rowsNow();
  const bal = TREASURY ? await rpc<{ value: number }>("getBalance", [TREASURY], 5000).then((b) => b.value / 1e9).catch(() => null) : null;
  const n = sum(rows, Date.now(), state.phoenix, RATES());
  const board = season(paid(rows, state.phoenix?.bps ?? 2), SEASON_START(), Date.now());
  const answer: HouseAnswer = { ...n, points: { season: 1, start: SEASON_START(), perFeeUsd: POINTS_PER_FEE_USD, issued: board.issued, wallets: board.wallets }, treasury: TREASURY || null, treasurySol: bal, readAt: state.lastRun, since: rows[0]?.at ?? null, note: !TREASURY ? "No treasury is set on this server." : state.lastError ? "The last reading of the chain did not finish; the figures are from the one before." : null };
  kept = { at: Date.now(), answer };
  return answer;
}
