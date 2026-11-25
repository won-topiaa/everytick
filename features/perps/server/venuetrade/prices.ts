/**
 * Dollar prices for quotes on venues that fill at an oracle price we cannot read ahead of time. They size an
 * order and set the worst price it accepts; the venue itself fills at its own oracle price.
 *
 * Two sources, no key for either:
 *  1. Pyth's price accounts on Solana, for tokens the venue itself maps to a Pyth feed and Pyth keeps updated;
 *  2. the mark of the same market on our own order book (Phoenix), for everything else.
 * A token with neither has no price, and its market is not offered.
 */
import "server-only";
import { PublicKey } from "@solana/web3.js";
import { getMultiple } from "../../../../lib/server/rpc";
import { live } from "../live";
import { ROLE, WEB_URL } from "../../../../lib/server/role";

const PYTH_PUSH = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
const ZERO = /^0+$/;
const MAX_AGE_S = 90;
const accountOf = new Map<string, string>();
function pythAccount(feedHex: string): string {
  let a = accountOf.get(feedHex);
  if (!a) { a = PublicKey.findProgramAddressSync([Buffer.from([0, 0]), Buffer.from(feedHex, "hex")], PYTH_PUSH)[0].toBase58(); accountOf.set(feedHex, a); }
  return a;
}
/** PriceUpdateV2: tag, writer, verification level (one or two bytes), then feed id, price, confidence, exponent, publish time. */
export function readPythAccount(d: Buffer, feedHex: string, nowS = Date.now() / 1000): number | null {
  if (d.length < 110) return null;
  const o = d[40] === 1 ? 41 : 42;
  if (d.subarray(o, o + 32).toString("hex") !== feedHex) return null;
  const price = Number(d.readBigInt64LE(o + 32)) * 10 ** d.readInt32LE(o + 48);
  const age = nowS - Number(d.readBigInt64LE(o + 52));
  return price > 0 && age < MAX_AGE_S ? price : null;
}

/** How a venue's token name reads on our book, and what one unit of ours is worth in theirs. */
const ON_PHOENIX: Record<string, [string, number]> = {
  XAU: ["GOLD", 1], XAG: ["SILVER", 1], EUR: ["EURUSD", 1], GBP: ["GBPUSD", 1], WBTC: ["BTC", 1], WETH: ["ETH", 1], WSOL: ["SOL", 1], WPUMP: ["PUMP", 1],
  PEPE: ["kPEPE", 0.001], BONK: ["kBONK", 0.001], SHIB: ["kSHIB", 0.001],
};
let marksKept: { at: number; map: Map<string, number> } | null = null;
async function phoenixMarks(): Promise<Map<string, number>> {
  if (marksKept && Date.now() - marksKept.at < 2000) return marksKept.map;
  type M = { symbol: string; mark: number | null }[];
  let rows: M = [];
  try {
    if (ROLE === "worker") { const r = await fetch(WEB_URL + "/api/live/markets", { cache: "no-store", signal: AbortSignal.timeout(2500) }); rows = r.ok ? ((await r.json()) as { markets?: M }).markets || [] : []; }
    else rows = live().list() as unknown as M;
  } catch { rows = []; }
  const map = new Map<string, number>();
  for (const m of rows) if (m.mark && m.mark > 0) map.set(m.symbol.replace(/-PERP$|-USDC?$/, ""), m.mark);
  if (map.size) marksKept = { at: Date.now(), map };
  return marksKept?.map || map;
}

const kept = new Map<string, { at: number; price: number; own: boolean }>();
/** Whether a token's last price came from an oracle (true) or from our own book (false). */
export const ownPrice = (key: string) => kept.get(key)?.own === true;
export interface PricedToken { key: string; name: string; pyth?: string }
/** token key → dollars. Tokens without a price are simply absent. */
export async function tokenPrices(tokens: PricedToken[], maxAgeMs = 2000): Promise<Map<string, number>> {
  const now = Date.now();
  const out = new Map<string, number>();
  const stale = tokens.filter((t) => { const k = kept.get(t.key); if (k && now - k.at < maxAgeMs) { out.set(t.key, k.price); return false; } return true; });
  if (!stale.length) return out;
  const onChain = stale.filter((t) => t.pyth && !ZERO.test(t.pyth));
  const [accs, marks] = await Promise.all([
    onChain.length ? getMultiple(onChain.map((t) => pythAccount(t.pyth!))).catch(() => null) : null,
    phoenixMarks(),
  ]);
  const fromPyth = new Map<string, number>();
  onChain.forEach((t, i) => { const d = accs?.data[i]; const v = d ? readPythAccount(d, t.pyth!) : null; if (v) fromPyth.set(t.key, v); });
  for (const t of stale) {
    const [sym, scale] = ON_PHOENIX[t.name] || [t.name, 1];
    const mark = marks.get(sym);
    const oracle = fromPyth.get(t.key) ?? (t.name === "USDC" || t.name === "USDT" ? 1 : undefined);
    const v = oracle ?? (mark ? mark * scale : undefined);
    if (v) { kept.set(t.key, { at: Date.now(), price: v, own: oracle != null }); out.set(t.key, v); }
  }
  return out;
}
