/**
 * What a followed wallet just did, from one transaction: the SOL and tokens it gained or lost (its own SOL account
 * and the token accounts it owns), read as a trade where it is one — bought a token with SOL or dollars, or sold one
 * for them — and as a transfer otherwise. Pure (tested). The stream: features/wallet/server/watch.ts.
 */
import { deltas, USDC, USDT, WSOL, type Norm } from "../../spot/model/tapeparse.ts";

const QUOTES = new Set([WSOL, USDC, USDT]);
/** below this a change is dust (rent, a fee), not part of what the wallet did */
const DUST_SOL = 0.002;

export type { MoveKind, WalletMove } from "./move.ts";
export { moveWords } from "./move.ts";
import type { WalletMove } from "./move.ts";

/** null when the wallet's balances did not change beyond dust */
export function moveOf(n: Norm, wallet: string): WalletMove | null {
  const d = deltas(n);
  const tokens = new Map<string, number>();
  for (const [k, v] of d) { const [owner, mint] = k.split("|"); if (owner === wallet && Math.abs(v) > 0) tokens.set(mint, (tokens.get(mint) || 0) + v); }
  const i = n.keys.indexOf(wallet);
  // native SOL change, with the fee given back when this wallet paid it (it is not part of the trade)
  let sol = i >= 0 && n.pre[i] != null && n.post[i] != null ? (n.post[i] - n.pre[i] + (i === 0 ? n.fee : 0)) / 1e9 : 0;
  sol += tokens.get(WSOL) || 0; tokens.delete(WSOL);
  const usd = (tokens.get(USDC) || 0) + (tokens.get(USDT) || 0); tokens.delete(USDC); tokens.delete(USDT);
  if (Math.abs(sol) < DUST_SOL) sol = 0;
  const rest = [...tokens].filter(([m]) => !QUOTES.has(m)).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const base = { wallet, sig: n.sig, slot: n.slot, time: n.time, sol, usd, other: null as WalletMove["other"] };
  if (!rest.length) {
    if (!sol && !usd) return null;
    return { ...base, kind: sol + usd > 0 ? "received" : "sent", mint: null, amount: 0 };
  }
  const [mint, amount] = rest[0];
  const paid = sol < 0 || usd < 0, got = sol > 0 || usd > 0;
  if (amount > 0 && paid) return { ...base, kind: "bought", mint, amount };
  if (amount < 0 && got) return { ...base, kind: "sold", mint, amount: -amount };
  const second = rest.find(([m, v]) => m !== mint && Math.sign(v) !== Math.sign(amount));
  if (second) {
    // a token for a token: say it from the side of the one gained
    const [inM, inA] = amount > 0 ? [mint, amount] : second, [outM, outA] = amount > 0 ? second : [mint, amount];
    return { ...base, kind: "swapped", mint: inM, amount: inA, other: { mint: outM, amount: -outA } };
  }
  return { ...base, kind: amount > 0 ? "received" : "sent", mint, amount: Math.abs(amount) };
}

