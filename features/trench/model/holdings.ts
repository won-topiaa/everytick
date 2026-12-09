import { USDC_MINT, USDG_MINT } from "../../wallet/model/usdg.ts";

export interface HoldingRow {
  mint: string;
  amount: number;
  raw: string;
  usd?: number;
  symbol?: string;
  icon?: string;
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";
const balance = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

export function parseHoldings(v: unknown, owner: string) {
  if (!record(v) || v.owner !== owner || !balance(v.sol) || !balance(v.phoenixUsdc) || !Array.isArray(v.rows)) throw Error("Wallet balances are unavailable.");
  const rows: HoldingRow[] = v.rows.map((r: unknown) => {
    if (!record(r) || typeof r.mint !== "string" || !r.mint || !balance(r.amount)
      || typeof r.raw !== "string" || !/^\d{1,20}$/.test(r.raw)) throw Error("Incomplete wallet balances.");
    const meta = record(r.token) ? r.token : r;
    return { mint: r.mint, amount: r.amount, raw: r.raw, usd: balance(r.usd) ? r.usd : undefined,
      symbol: typeof meta.symbol === "string" ? meta.symbol : undefined, icon: typeof meta.icon === "string" ? meta.icon : undefined };
  });
  const tokenBalance = (mint: string) => rows.find(r => r.mint === mint)?.amount ?? 0;
  const usdc = tokenBalance(USDC_MINT);
  return { owner, sol: v.sol, usdc: v.phoenixUsdc, dollars: usdc + tokenBalance(USDG_MINT), rows };
}
export type TrenchBalances = ReturnType<typeof parseHoldings>;
