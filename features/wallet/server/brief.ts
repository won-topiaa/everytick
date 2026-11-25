/**
 * The wallets a trader follows, each at a glance, from our own record only (features/wallet/server/store.ts): no
 * chain is read here, so a list of twenty wallets costs twenty small queries, not six thousand transactions.
 * The record of a wallet moves on whenever it is looked up; the block that shows this list looks its wallets up
 * one at a time, slowly, while it is on screen.
 */
import { briefOf, type WalletBrief } from "@/features/wallet/model/pnl";
import { recordOf } from "@/features/wallet/server/store";
import { priced } from "@/features/spot/server/holdings";

export const MAX_BRIEFS = 24;
/** `whole`: everything listed for the wallet has been read, so its profit figure is its own and not a part of it */
export type Brief = WalletBrief & { symbol: string | null; whole: boolean };
const held = new Map<string, { at: number; value: WalletBrief & { whole: boolean } }>();

export async function walletBriefs(owners: readonly string[], now = Date.now()): Promise<Brief[]> {
  const out: (WalletBrief & { whole: boolean })[] = [];
  for (const owner of [...new Set(owners)].slice(0, MAX_BRIEFS)) {
    const h = held.get(owner);
    if (h && now - h.at < 15_000) { out.push(h.value); continue; }
    const rec = recordOf(owner, now), value = { ...briefOf(owner, rec ? rec.rows : null), whole: !!rec?.newest };
    held.set(owner, { at: now, value }); out.push(value);
  }
  if (held.size > 500) for (const [k, v] of held) if (now - v.at > 60_000) held.delete(k);
  const names = new Map<string, string>();
  try { for (const [mint, t] of await priced([...new Set(out.map((b) => b.last?.mint).filter((m): m is string => !!m))])) names.set(mint, String(t.symbol || "")); } catch { /* a name is a courtesy */ }
  return out.map((b) => ({ ...b, symbol: b.last ? names.get(b.last.mint) || null : null }));
}
