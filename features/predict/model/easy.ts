/**
 * Easy mode: a token traded as a question. "Higher in 1 hour?" — Yes buys the token for a fixed stake of SOL, and
 * when the hour is up the same tokens are sold back for SOL. There is no No and no leverage: the most it can lose
 * is the stake, and there is no moment to choose for selling. It is an ordinary swap in and an ordinary swap out,
 * the way an execution algo runs (features/perps/algorun.ts): this browser holds the plan and, at the time,
 * builds the sale and asks the wallet to sign it. Nothing is held by us; a closed tab sells when it is next open.
 *
 * Shared by the block and its runner; nothing here reaches the network.
 */
export const EASY_SPANS: { id: string; label: string; words: string; ms: number }[] = [
  { id: "15m", label: "15m", words: "15 minutes", ms: 15 * 60_000 },
  { id: "1h", label: "1h", words: "1 hour", ms: 60 * 60_000 },
  { id: "4h", label: "4h", words: "4 hours", ms: 4 * 60 * 60_000 },
];
/** stakes in SOL: small on purpose; this is the mode for a quick view, not for size */
export const EASY_STAKES = [0.05, 0.1, 0.25, 0.5];

export type CallStatus = "open" | "selling" | "sold" | "failed";
export interface Call {
  id: string; wallet: string; mint: string; symbol: string; icon: string | null; decimals: number;
  stakeSol: number; entryPrice: number; openedAt: number; dueAt: number;
  /** raw units the buy brought into the wallet (its balance after, less before); what the sale sells */
  bought: string;
  status: CallStatus; buySig: string; sellSig?: string; outSol?: number; error?: string;
}

/** A token worth putting a question to: one that trades enough that an hour later it can still be sold. */
export interface EasyToken { mint: string; symbol: string; icon: string | null; decimals: number; price: number; change1h: number | null; liquidity: number; vol1h: number; risk: number; insidersPct?: number | null }
/** Scout's reading of a launch (features/scout/server/intel.ts intelBrief). */
export interface ScoutBrief { kind: string; insidersPct: number | null; bad: number }
/** Insiders holding this share of supply or more is what the research block marks red (features/workspace/research.tsx). */
export const INSIDERS_MAX = 20;
/**
 * Scout clears a token when it has read the launch itself (not a partial reading), found no bad sign in how the
 * deployer and the launch wallets behaved, and the launch insiders hold under a fifth of the supply now. A token
 * Scout has not read yet is not cleared: it is read in the background and may appear a few minutes later.
 */
export const scoutClears = (b: ScoutBrief | null | undefined) => !!b && b.bad === 0 && b.insidersPct != null && b.insidersPct < INSIDERS_MAX;
/** memecoins that never had a launchpad, by symbol: the old ones the lists still rank */
const MEMES = new Set(["BONK", "WIF", "POPCAT", "MEW", "PENGU", "FARTCOIN", "PUMP", "MOODENG", "GOAT", "PNUT", "SPX", "TRUMP", "MELANIA", "BOME", "SLERF", "MYRO", "WEN", "GIGA", "CHILLGUY", "AI16Z", "ZEREBRO", "USELESS"]);
/** A memecoin: launched on a launchpad (pump.fun, letsbonk, stonk.fun, …) or one of the old ones by name. Shares, majors and stablecoins are not asked about here. */
export const isMeme = (r: { launchpad?: string | null; symbol?: string }) => !!r.launchpad || MEMES.has((r.symbol || "").toUpperCase());
/**
 * Easy mode asks only about memecoins that have graduated from their launchpad (they trade in a real pool now),
 * that Scout clears, and that trade enough to be sold an hour later.
 */
export interface EasyRow { mint?: string; symbol?: string; icon?: string | null; decimals?: number; price?: number | null; change1h?: number | null; liquidity?: number | null; vol1h?: number | null; risk?: number | null; launchpad?: string | null; graduatedPool?: string | null; intel?: ScoutBrief | null }
export function pickTokens(rows: EasyRow[], max = 12): EasyToken[] {
  const STABLE = /^(USDC|USDT|USDG|PYUSD|USD1|USDS|JUPUSD|EURC|USDe)$/i;
  const seen = new Set<string>();
  const out: EasyToken[] = [];
  for (const r of rows) {
    if (!r.mint || seen.has(r.mint) || !r.symbol || STABLE.test(r.symbol) || !isMeme(r)) continue;
    if (!r.graduatedPool || !scoutClears(r.intel)) continue;
    if (!((r.price || 0) > 0) || (r.liquidity || 0) < 50_000 || (r.vol1h || 0) < 10_000 || (r.risk ?? 100) >= 60) continue;
    seen.add(r.mint);
    out.push({ mint: r.mint, symbol: r.symbol, icon: r.icon || null, decimals: r.decimals ?? 6, price: r.price!, change1h: r.change1h ?? null, liquidity: r.liquidity!, vol1h: r.vol1h!, risk: r.risk ?? 0, insidersPct: r.intel!.insidersPct });
    if (out.length >= max) break;
  }
  return out;
}

/** Calls whose time is up and are not yet being sold. */
export const due = (calls: Call[], now = Date.now()) => calls.filter((c) => c.status === "open" && c.dueAt <= now);
/** What a call stands at: the price move since it opened, as a fraction, and what the tokens are worth in SOL. */
export function standing(c: Call, price: number | null, solPrice: number | null): { move: number | null; worthSol: number | null } {
  if (!(price && price > 0)) return { move: null, worthSol: null };
  const move = price / c.entryPrice - 1;
  const tokens = Number(c.bought) / 10 ** c.decimals;
  return { move, worthSol: solPrice && solPrice > 0 ? (tokens * price) / solPrice : null };
}
/** "42:10", "1:05:03": the time left, never below zero. */
export function left(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? h + ":" + two(m) + ":" + two(r) : m + ":" + two(r);
}
/** Of the tokens a call bought, what can be sold now: no more than the wallet still holds of them. */
export function toSell(c: Call, balanceRaw: bigint): bigint {
  const b = BigInt(c.bought || "0");
  return balanceRaw < b ? balanceRaw : b;
}

/** The calls kept in this browser, read back defensively: anything malformed is dropped, never acted on. */
export function readCalls(raw: string | null): Call[] {
  try {
    const j = JSON.parse(raw || "[]");
    if (!Array.isArray(j)) return [];
    return j.filter((c): c is Call => !!c && typeof c.id === "string" && typeof c.mint === "string" && typeof c.wallet === "string" && /^\d+$/.test(String(c.bought)) && Number.isFinite(c.dueAt) && ["open", "selling", "sold", "failed"].includes(c.status))
      // a sale that was under way when the tab closed is tried again: it either landed (the balance shows it) or not
      .map((c) => (c.status === "selling" ? { ...c, status: "open" as const } : c));
  } catch { return []; }
}
/** Finished calls are kept for a day, so the list shows what happened and then clears itself. */
export const prune = (calls: Call[], now = Date.now()) => calls.filter((c) => c.status === "open" || c.status === "selling" || now - c.dueAt < 86_400_000).slice(-50);
