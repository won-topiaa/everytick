import "server-only";
import { egressFetch } from "@/lib/server/egress";

export interface CollateralAsset {
  id: string; symbol: string; decimals: number; assetIndex: number; active: boolean;
  marketIndex: number | null; minDiscountBps: number; maxDiscountBps: number; globalCap: string;
}

let cached: { assets: CollateralAsset[]; at: number } | undefined;
let loading: Promise<CollateralAsset[]> | undefined;
export function collateralAssets(): Promise<CollateralAsset[]> {
  if (cached && Date.now() - cached.at < 30_000) return Promise.resolve(cached.assets);
  return loading ??= (async () => {
    const base = (process.env.DATA_API_URL || "https://perp-api.phoenix.trade").replace(/\/$/, "");
    const local = await fetch("http://127.0.0.1:" + (process.env.RELAY_PORT || "8791") + "/tx", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "collateral-assets", authority: "11111111111111111111111111111111" }), signal: AbortSignal.timeout(1800),
    }).catch(() => null);
    const res = local?.ok ? local : await egressFetch(base + "/v1/collateral/assets", { lane: "trade", timeoutMs: 4500 });
    if (!res.ok) throw new Error("Collateral registry unavailable");
    const { assets } = await res.json() as { assets: { assetIndex: number; symbol: string; decimals: number; spot?: {
      isActive: boolean; mint?: string; perpAssetIndex?: number; minMarginDiscountBps: number; maxMarginDiscountBps: number; maxGlobalBalance: string;
    } }[] };
    const rows = assets.filter(a => Number.isInteger(a.assetIndex) && Number.isInteger(a.decimals) && a.decimals >= 0 && a.decimals <= 18 && (
      a.spot ? a.spot.mint ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a.spot.mint) : a.symbol === "SOL" : a.symbol === "USDC"
    )).map(a => ({
      id: a.spot?.mint || a.symbol, symbol: a.symbol, decimals: a.decimals, assetIndex: a.assetIndex, active: a.spot?.isActive ?? true,
      marketIndex: a.spot?.perpAssetIndex ?? null, minDiscountBps: a.spot?.minMarginDiscountBps ?? 0,
      maxDiscountBps: a.spot?.maxMarginDiscountBps ?? 0, globalCap: String(a.spot?.maxGlobalBalance ?? 0),
    }));
    if (!rows.length) throw new Error("Empty collateral registry");
    cached = { assets: rows, at: Date.now() };
    return rows;
  })().finally(() => { loading = undefined; });
}
