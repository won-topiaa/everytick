/**
 * Phoenix orders sent through us, as they confirm: the half of the house ledger the treasury cannot show. Our builder
 * fee on Phoenix accrues inside Phoenix (the builder account), not as a transfer, so the treasury never sees it. Each
 * confirmed transaction that called Phoenix through our send path is written here with its signer; the wallet's fills
 * are then read from the venue (once per two minutes per wallet), and the fills whose signature is ours are the trades
 * our fee was taken on (features/house/server/house.ts).
 *
 *   house_routed(sig, wallet, at)
 */
import "server-only";
import { db, syncWallet } from "@/features/points/server/db";

let made = false;
function table() {
  const d = db();
  if (!made) { d.exec(`CREATE TABLE IF NOT EXISTS house_routed (sig TEXT PRIMARY KEY, wallet TEXT NOT NULL, at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS house_routed_wallet ON house_routed(wallet);`); made = true; }
  return d;
}

const asked = new Map<string, number>();
export function recordRouted(sig: string, wallet: string) {
  table().prepare("INSERT OR IGNORE INTO house_routed (sig, wallet, at) VALUES (?, ?, ?)").run(sig, wallet, Date.now());
  // the fills arrive at the venue a moment after the transaction: read them a little later, once per two minutes a wallet
  const last = asked.get(wallet) || 0;
  if (Date.now() - last < 120_000) return;
  asked.set(wallet, Date.now());
  if (asked.size > 5000) for (const k of [...asked.keys()].slice(0, 1000)) asked.delete(k);
  setTimeout(() => { void syncWallet(wallet).catch(() => undefined); }, 8000);
}

/** Taker fills on Phoenix that came from our own transactions: what our builder fee was taken on. */
export function routedFills(): { wallet: string; at: number; notionalUsd: number; sig: string }[] {
  const d = table();
  try {
    return d.prepare(`SELECT r.wallet AS wallet, f.time AS at, ABS(f.base_delta) * f.price AS notionalUsd, f.signature AS sig
      FROM house_routed r JOIN fills f ON f.signature = r.sig AND f.pubkey = r.wallet WHERE f.liquidity = 'taker'`).all() as unknown as { wallet: string; at: number; notionalUsd: number; sig: string }[];
  } catch { return []; }
}

/**
 * The Phoenix transactions a wallet sent through us, oldest first: the trades the Portfolio's everytick profit counts
 * (owner, 1 Dec 2026: "only trades made through everytick count toward the return").
 */
export function routedOf(wallet: string, max = 5000): { sig: string; at: number }[] {
  try {
    return (table().prepare("SELECT sig, at FROM house_routed WHERE wallet = ? ORDER BY at DESC LIMIT ?").all(wallet, max) as unknown as { sig: string; at: number }[]).reverse();
  } catch { return []; }
}
