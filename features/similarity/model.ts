import { DEFAULT_SHAPE } from "./weight.ts";
export const FRAMES = { "1s": 1, "15s": 15, "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 } as const;
export type Frame = keyof typeof FRAMES;
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number; count: number }
export interface Series { symbol: string; source: string; candles: Candle[] }
export type Input = {
  symbol: string; market_type: "market" | "crypto" | "stock" | "spot"; timeframe: Frame; window_size: number;
  weights: { fractal: number; state: number }; search_scope: "same_symbol" | "peers"; top_k: number;
  forecast_horizons: number[]; as_of: number;
};
export const mintPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function parseInput(value: unknown, now = Math.floor(Date.now() / 1000)): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Expected search parameters.");
  const v = value as Record<string, unknown>;
  const market = v.market_type ?? "market";
  if (market !== "market" && market !== "spot" && market !== "crypto" && market !== "stock") throw Error("Unknown market type.");
  const raw = typeof v.symbol === "string" ? v.symbol.trim() : "";
  const symbol = market === "spot" ? raw : raw.toUpperCase().replace(/\/(USD|USDT)$/,"");
  if (!(market === "spot" ? mintPattern : /^[A-Z0-9][A-Z0-9._-]{0,24}$/).test(symbol)) throw Error("Enter a market symbol or an exact Solana mint.");
  const timeframe = v.timeframe ?? "4h";
  if (typeof timeframe !== "string" || !Object.hasOwn(FRAMES,timeframe)) throw Error("Unsupported candle interval.");
  const w = v.window_size ?? 60, k = v.top_k ?? 5, asOf = v.as_of ?? now;
  if (typeof w !== "number" || ![30,60,120].includes(w)) throw Error("Choose 30, 60 or 120 bars.");
  if (typeof k !== "number" || !Number.isInteger(k) || k<1 || k>5) throw Error("Choose 1–5 matches.");
  if (typeof asOf !== "number" || !Number.isSafeInteger(asOf) || asOf<1 || asOf>now) throw Error("Invalid observation time.");
  // led by the shape (owner, 3 Dec 2026): at half and half the indicator state outweighed it (search.ts SHAPE_FLOOR)
  const mode = v.mode ?? "hybrid", weights = v.weights ?? { fractal: DEFAULT_SHAPE / 100, state: 1 - DEFAULT_SHAPE / 100 };
  if (!["hybrid","fractal","state"].includes(String(mode)) || !weights || typeof weights!=="object") throw Error("Invalid similarity mode.");
  const {fractal,state} = weights as Record<string, unknown>;
  if (typeof fractal!=="number" || typeof state!=="number" || !Number.isFinite(fractal+state) || Math.min(fractal,state)<0 || Math.abs(fractal+state-1)>1e-6) throw Error("Weights must add to one.");
  const scope = v.search_scope ?? "same_symbol";
  if (scope!=="same_symbol" && scope!=="peers" || market==="spot" && scope==="peers") throw Error("Unsupported search scope.");
  const horizons = v.forecast_horizons ?? [5,10,20];
  if (!Array.isArray(horizons) || !horizons.length || horizons.length>3 || horizons.some(h=>typeof h!=="number" || !Number.isInteger(h) || h<1 || h>20)) throw Error("Choose up to three horizons of 1–20 bars.");
  const shape = mode==="fractal"?1:mode==="state"?0:fractal;
  return {symbol,market_type:market,timeframe:timeframe as Frame,window_size:w,top_k:k,as_of:asOf,search_scope:scope,
    weights:{fractal:shape,state:1-shape},forecast_horizons:[...new Set<number>(horizons)].sort((a,b)=>a-b)};
}
