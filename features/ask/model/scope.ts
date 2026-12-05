import type { Subject } from "./facts.ts";

interface Stock {
  mint: string; symbol: string; company: string; ticker: string; issuer: string; sector: string;
  alt?: Stock[];
}
interface PreIpo { mint: string; symbol: string; company: string }

/** Only the server's existing verified lists can select an Ask subject. */
export function subjectForMint(mint: string, stocks: Stock[], preipo: PreIpo[]): Subject | null {
  for (const company of stocks) {
    const stock = [company, ...(company.alt || [])].find((s) => s.mint === mint);
    if (stock) return {
      symbol: stock.symbol, name: stock.company, ticker: stock.ticker,
      issuer: stock.issuer, sector: stock.sector, assetClass: "stock",
    };
  }
  const token = preipo.find((p) => p.mint === mint);
  return token ? { symbol: token.symbol, name: token.company, assetClass: "preipo", ticker: null, issuer: "PreStocks" } : null;
}
