/**
 * Pure telemetry derivations for Spot cards and rows.
 *
 * Surfaces the rich on-chain flow and holder signals already collected by the worker
 * (net USD flow, buy/sell pressure, net 5m buyers, dev/top-10/insider concentration)
 * in compact badges without inventing client-side fetches.
 */
export interface SpotTelemetryInput {
  buyUsd1h?: number | null;
  sellUsd1h?: number | null;
  buys1h?: number | null;
  sells1h?: number | null;
  traders1h?: number | null;
  netBuyers5m?: number | null;
  dev_pct?: number | null;
  top10_pct?: number | null;
  organic?: number | null;
  mintRenounced?: boolean | null;
  freezeRenounced?: boolean | null;
  intel?: { insidersPct?: number | null } | null;
}

export interface TokenSignal {
  key: string;
  label: string;
  value: string;
  tone: "good" | "warn" | "bad" | "neutral";
  title: string;
}

export function netFlow1h(t: SpotTelemetryInput): number | null {
  const buy = t.buyUsd1h ?? 0;
  const sell = t.sellUsd1h ?? 0;
  if (!(buy > 0) && !(sell > 0)) return null;
  return buy - sell;
}

export function buyShare1h(t: SpotTelemetryInput): number | null {
  const buyUsd = t.buyUsd1h ?? 0;
  const sellUsd = t.sellUsd1h ?? 0;
  if (buyUsd + sellUsd > 0) return Math.max(0, Math.min(1, buyUsd / (buyUsd + sellUsd)));
  const buys = t.buys1h ?? 0;
  const sells = t.sells1h ?? 0;
  if (buys + sells > 0) return Math.max(0, Math.min(1, buys / (buys + sells)));
  return null;
}

export function formatSignedUsd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : v < 0 ? "−" : "";
  const a = Math.abs(v);
  if (a >= 1e9) return sign + "$" + (a / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return sign + "$" + (a / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return sign + "$" + (a / 1e3).toFixed(a >= 1e4 ? 0 : 1) + "K";
  return sign + "$" + Math.round(a);
}

export function tokenSignals(t: SpotTelemetryInput): TokenSignal[] {
  const out: TokenSignal[] = [];

  if (t.mintRenounced === false || t.freezeRenounced === false) {
    const which = t.mintRenounced === false && t.freezeRenounced === false
      ? "Mint & freeze active"
      : t.mintRenounced === false
        ? "Mint active"
        : "Freeze active";
    out.push({ key: "auth", label: "Auth", value: "Live", tone: "bad", title: which });
  }

  if (t.intel?.insidersPct != null && Number.isFinite(t.intel.insidersPct)) {
    const p = Math.round(t.intel.insidersPct);
    out.push({
      key: "ins",
      label: "Ins",
      value: p + "%",
      tone: p >= 15 ? "bad" : p >= 6 ? "warn" : "good",
      title: `Insiders hold ${p}%`,
    });
  }

  if (t.dev_pct != null && Number.isFinite(t.dev_pct)) {
    const p = Math.round(t.dev_pct);
    out.push({
      key: "dev",
      label: "Dev",
      value: p + "%",
      tone: p >= 15 ? "bad" : p >= 5 ? "warn" : "good",
      title: `Developer holds ${p}%`,
    });
  }

  if (t.top10_pct != null && Number.isFinite(t.top10_pct)) {
    const p = Math.round(t.top10_pct);
    out.push({
      key: "t10",
      label: "T10",
      value: p + "%",
      tone: p >= 50 ? "bad" : p >= 30 ? "warn" : "good",
      title: `Top 10 holders own ${p}%`,
    });
  }

  if (t.netBuyers5m != null && Number.isFinite(t.netBuyers5m) && t.netBuyers5m !== 0) {
    const n = Math.round(t.netBuyers5m);
    out.push({
      key: "nb5",
      label: "5m",
      value: (n > 0 ? "+" : "−") + Math.abs(n),
      tone: n > 0 ? "good" : "bad",
      title: `${n > 0 ? "+" : "−"}${Math.abs(n)} net buyers in the last 5 minutes`,
    });
  }

  return out.slice(0, 3);
}

/**
 * Detects dust-trade valuation mirages where a dormant/unseeded pool ($0-$500 liquidity)
 * prints an absurd price & multi-billion market cap from a sub-dollar swap (e.g. dormant xStock mints
 * like HPEx/JBLx/AXTIx/REGNx showing $300k-$7M/share and $90B-$105B MCap on $0.0-$0.7 liquidity).
 */
export function isPhantomValuation(input: {
  name?: string | null;
  price: number | null;
  mcap: number | null;
  liquidity: number | null;
  vol24h: number;
  curve: number | null;
}): boolean {
  const mc = input.mcap ?? 0;
  const liq = input.liquidity ?? 0;
  const vol = input.vol24h || 0;
  const isTokenizedStock = /\b(xStock|Ondo Tokenized)\b/i.test(input.name || "");
  if (isTokenizedStock && liq < 2_000 && vol < 2_000) return true;
  if (input.curve == null) {
    if (mc >= 500_000 && liq < 500 && vol < 500) return true;
    if (mc >= 10_000_000 && liq < 5_000 && vol < 5_000) return true;
    if (input.liquidity != null && liq < 10_000 && liq >= 0 && mc >= 500_000 && mc / Math.max(1, liq) > 10_000) return true;
  }
  return false;
}
