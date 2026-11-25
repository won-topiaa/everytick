export interface RouteLeg {
  swapInfo: { label: string; inputMint: string; outputMint: string; ammKey?: string };
  percent?: number | null;
  bps?: number | null;
}

export function routeShare(leg: RouteLeg): string | null {
  const pct = leg.bps != null ? leg.bps / 100 : leg.percent;
  return typeof pct === "number" && Number.isFinite(pct) && pct > 0 && pct <= 100 ? pct + "%" : null;
}

/** Sells pay the fixed SOL transfer after the route delivers its output. */
export function netOutput(raw: string, fee?: { side: string; lamports: number } | null): string {
  if (!fee || fee.side !== "sell") return raw;
  const net = BigInt(raw) - BigInt(fee.lamports);
  return (net > 0n ? net : 0n).toString();
}

/** Jupiter accepts comma-separated labels. A ticket selects exactly one. */
export function validVenueLabel(label: unknown): label is string {
  return typeof label === "string" && label.trim() === label && label.length > 0 && label.length <= 80 && !/[,\x00-\x1f\x7f]/.test(label);
}

export function matchesVenue(legs: RouteLeg[], venue: string): boolean {
  return legs.length > 0 && legs.every(leg => leg.swapInfo.label === venue);
}

/** The pool feed uses protocol families and the router uses program-specific labels. */
export function poolVenue(dex: string, kind: string | null): string | null {
  const design = kind?.toLowerCase();
  switch (dex.toLowerCase()) {
    case "orca": return design === "wp" || design === "whirlpool" ? "Whirlpool" : null;
    case "raydium":
      if (design === "launchlab") return "Raydium Launchlab";
      if (!design || design === "amm" || design === "ammv4" || design === "amm v4") return "Raydium";
      if (design === "clmm") return "Raydium CLMM";
      if (design === "cpmm") return "Raydium CP";
      return null;
    case "meteora":
      if (design === "dbc") return "Dynamic Bonding Curve";
      if (design === "dlmm") return "Meteora DLMM";
      if (design === "dyn2" || design === "damm v2" || design === "dammv2") return "Meteora DAMM v2";
      return null;
    case "pumpswap": return "Pump.fun Amm";
    default: return kind ? null : dex;
  }
}

/** A label can match while the pool does not. Some routers omit AMM accounts. */
export function poolMatch(legs: RouteLeg[], id: string): string {
  if (legs.some(leg => leg.swapInfo.ammKey === id)) return "Uses selected pool";
  return legs.length && legs.every(leg => leg.swapInfo.ammKey) ? "Routes through other pools" : "Pool address unavailable";
}
