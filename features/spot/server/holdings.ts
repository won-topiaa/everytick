/** Wallet token holdings: SPL + Token-2022 balances priced through Jupiter (prices cached 30 s). */
import { PublicKey } from "@solana/web3.js";
import { USDC } from "@/features/wallet/model/pnl";
import { ataOf } from "@/features/wallet/send";
import { rpc } from "../../../lib/server/rpc";
import { shape, type RawToken, type Token } from "./tokens";

import { jupHeaders, jupTake, jupSaw429, JUP_HOST } from "./jupbudget";
import { cap } from "@/lib/bounded";
const JUP = process.env.JUP_TOKENS_URL || JUP_HOST + "/tokens/v2";
const SOL = "So11111111111111111111111111111111111111112";
const priceCache = new Map<string, { at: number; raw: RawToken }>();

export interface Holding { token: Token | null; mint: string; amount: number; /** base units held, as a decimal string */ raw?: string; usd: number | null; price: number | null; program: "spl" | "token-2022" }

export async function priced(mints: string[]): Promise<Map<string, RawToken>> {
  const out = new Map<string, RawToken>();
  const need: string[] = [];
  const now = Date.now();
  for (const m of mints) { const c = priceCache.get(m); if (c && now - c.at < 30_000) out.set(m, c.raw); else need.push(m); }
  for (let i = 0; i < need.length; i += 100) {
    const batch = need.slice(i, i + 100);
    try {
      if (!jupTake("trade")) continue;
      const r = await fetch(JUP + "/search?query=" + batch.join(","), { signal: AbortSignal.timeout(8000), headers: jupHeaders(JUP) });
      if (r.status === 429) jupSaw429();
      if (!r.ok) continue;
      const rows = (await r.json()) as RawToken[];
      for (const t of rows) { out.set(t.id, t); cap(priceCache.set(t.id, { at: now, raw: t }), 20_000); }
    } catch { /* unpriced */ }
  }
  return out;
}

/** `solUsd` is the dollar worth of the SOL held (sol × price), not SOL's price: the account sheet once multiplied it by
 *  the amount again and showed 0.4732 SOL as $16.31 instead of $34.46 (owner's report, 17 Nov). */
export async function holdings(owner: string): Promise<{ phoenixUsdc: number; sol: number; solUsd: number | null; total: number; rows: Holding[] }> {
  const [lam, spl, t22] = await Promise.all([
    rpc<{ value: number }>("getBalance", [owner, { commitment: "confirmed" }], 6000),
    rpc<{ value: { pubkey: string; account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null; decimals: number; amount: string } } } } } }[] }>("getTokenAccountsByOwner", [owner, { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }, { encoding: "jsonParsed", commitment: "confirmed" }], 8000),
    rpc<{ value: { pubkey: string; account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null; decimals: number; amount: string } } } } } }[] }>("getTokenAccountsByOwner", [owner, { programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }, { encoding: "jsonParsed", commitment: "confirmed" }], 8000),
  ]);
  // `raw`: base units held. The shown amount carries a share's ScaledUiAmount multiplier; anything that sells
  // takes a part of the raw units, never the shown amount times the decimals (features/spot/model/scaled.ts)
  const bal = new Map<string, { amount: number; raw: bigint; decimals: number; program: "spl" | "token-2022" }>();
  for (const [list, program] of [[spl.value, "spl"], [t22.value, "token-2022"]] as const) {
    for (const a of list) {
      const info = a.account.data.parsed.info;
      const amt = info.tokenAmount.uiAmount || 0;
      if (amt <= 0) continue;
      const cur = bal.get(info.mint);
      bal.set(info.mint, { amount: (cur?.amount || 0) + amt, raw: (cur?.raw || 0n) + BigInt(info.tokenAmount.amount || "0"), decimals: info.tokenAmount.decimals, program });
    }
  }
  const depositAccount = ataOf(new PublicKey(owner), new PublicKey(USDC), new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")).toBase58();
  const phoenixUsdc = spl.value.find(a => a.pubkey === depositAccount)?.account.data.parsed.info.tokenAmount.uiAmount ?? 0;
  const mints = [...bal.keys()];
  const prices = await priced([SOL, ...mints]);
  const solPrice = prices.get(SOL)?.usdPrice ?? null;
  const sol = lam.value / 1e9;
  const rows: Holding[] = mints.map((mint) => {
    const raw = prices.get(mint);
    const token = raw ? shape(raw, null) : null;
    const b = bal.get(mint)!;
    const amount = b.amount;
    // a pool's price is per base unit (what swaps move); a tokenized share shows `multiplier` units per base unit,
    // so its worth is the base units times the price, and its price per shown unit is the price over the multiplier
    // (Solana's Scaled UI Amount guide; Birdeye's "share price" = raw price / multiplier)
    const units = Number(b.raw) / 10 ** b.decimals;
    const per = raw?.usdPrice ?? null;
    const price = per != null && amount > 0 && units > 0 ? per * (units / amount) : per;
    return { token, mint, amount, raw: b.raw.toString(), price, usd: per != null ? units * per : null, program: b.program };
  }).sort((a, b) => (b.usd || 0) - (a.usd || 0));
  const total = (solPrice != null ? sol * solPrice : 0) + rows.reduce((s, r) => s + (r.usd || 0), 0);
  return { phoenixUsdc, sol, solUsd: solPrice != null ? sol * solPrice : null, total, rows };
}
