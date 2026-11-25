import type { EquityPage, Row } from "./archiveGap.ts";

export type DayReference = { source: "Ondo" | "Kraken" | "Ticking" | "xStocks"; symbol: string; asOf: number; price: number; change: number; spark?: number[] };
type Point = { timestamp: number; price: string };
type Asset = { symbol: string; ticker: string; underlyingMarket?: {ticker?:string}; primaryMarket?: { symbol: string; price: string; priceChangePct24h: string; priceHistory24h: Point[] } };
const day = 86_400_000;
function numeric(value: unknown) {
  return typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
}
/** Only the issuer's identified token and observations straddling the 24h window qualify. */
export function ondoDays(data: { lastUpdatedAt: string; assets: Asset[] }, now: number) {
  const out = new Map<string, DayReference>();
  const at = Date.parse(data.lastUpdatedAt);
  if (!Number.isFinite(at) || at > now + 60_000 || now - at > 30 * 60_000 || !Array.isArray(data.assets)) return out;
  for (const asset of data.assets) {
    const p = asset.primaryMarket;
    if (!p || asset.symbol !== asset.ticker + "on" || p.symbol !== asset.symbol || asset.underlyingMarket?.ticker !== asset.ticker || !Array.isArray(p.priceHistory24h)) continue;
    const price = numeric(p.price), change = numeric(p.priceChangePct24h) / 100;
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(change) || change <= -1) continue;
    const points = p.priceHistory24h.filter(b => Number.isSafeInteger(b.timestamp) && numeric(b.price) > 0 && Number.isFinite(numeric(b.price)));
    const first = points[0], last = points.at(-1);
    if (!first || !last || Math.abs(last.timestamp - at) > 20 * 60_000 || Math.abs(at - day - first.timestamp) > 30 * 60_000 || points.some((b,i) => i>0 && b.timestamp <= points[i-1].timestamp)) continue;
    const stride = Math.max(1, Math.ceil(points.length / 24));
    const spark = points.filter((_, i) => i % stride === 0 || i === points.length - 1).map(b => Number(b.price));
    out.set(asset.symbol, {source:"Ondo",symbol:asset.symbol,asOf:last.timestamp,price,change,spark});
  }
  return out;
}
export function krakenDay(t: {symbol: string; timestamp: string; last: number; change_pct: number; trades: number; volume: number}, now: number): DayReference | undefined {
  const at = Date.parse(t.timestamp);
  if (!t.symbol?.endsWith("x/USD") || !Number.isFinite(at) || at > now + 60_000 || now - at > day || !Number.isFinite(t.last) || t.last <= 0 ||
      !(t.trades > 0 && t.volume > 0) || !Number.isFinite(t.change_pct) || t.change_pct <= -100) return;
  return {source:"Kraken",symbol:t.symbol.slice(0,-4),asOf:at,price:t.last,change:t.change_pct/100};
}

/** Bucket observed OHLC in UTC. Never split coarser bars or insert trades in missing minutes. */
export function referencePage(series: string, source: string, interval: number, rows: Row[], before = Infinity, earlier = false): EquityPage {
  const bars: Row[] = [];
  let previous = 0;
  for (const [t,o,h,l,c,v,n] of rows) {
    if (!Number.isSafeInteger(t) || t<=previous || ![o,h,l,c,v,n].every(Number.isFinite) || l<=0 || l>Math.min(o,c) || h<Math.max(o,c) || v<0 || n<0) continue;
    previous=t;
    const start = Math.floor(t/interval)*interval;
    if (start>=before) continue;
    const last = bars.at(-1);
    if (last && last[0]===start) { last[2]=Math.max(last[2],h); last[3]=Math.min(last[3],l); last[4]=c; last[5]+=v; last[6]+=n; }
    else bars.push([start,o,h,l,c,v,n]);
  }
  const page = bars.slice(-600);
  return {series,source,interval,first:earlier ? null : bars[0]?.[0] ?? null,last:page.at(-1)?.[0] ?? null,more:bars.length>600 || (earlier && page.length>0),
    cols:{t:page.map(b=>b[0]),o:page.map(b=>b[1]),h:page.map(b=>b[2]),l:page.map(b=>b[3]),c:page.map(b=>b[4]),v:page.map(b=>b[5]),n:page.map(b=>b[6])}};
}

/** Use closed composite bars near both actual UTC boundaries. A closed session is not a flat day. */
export function compositeDay(page:EquityPage, now:number):DayReference | undefined {
  if(page.source!=="Ticking equity composite" || !page.series.startsWith("eq:US:") || page.interval!==300) return;
  const t=page.cols.t, c=page.cols.c, end=now/1000, step=page.interval;
  let last=t.length-1;
  while(last>=0 && t[last]+step>end) last--;
  if(last<1 || end-(t[last]+step)>step*2) return;
  const target=t[last]-86400;
  let first=last-1;
  while(first>=0 && t[first]>target) first--;
  if(first<0 || target-t[first]>step || !(c[last]>0 && c[first]>0)) return;
  const spark:number[]=[];
  for(let i=first;i<=last;i++) if(i===first || i===last || Math.floor(t[i]/3600)!==Math.floor(t[i-1]/3600)) spark.push(c[i]);
  return {source:"Ticking",symbol:page.series.slice(6),asOf:(t[last]+step)*1000,price:c[last],change:c[last]/c[first]-1,spark};
}

/** The issuer publishes a current indicative quote. Compare only actual local observations of that mint. */
export function observedIssuerDay(symbol:string, samples:{at:number;price:number}[], now:number):DayReference | undefined {
  const last=samples.at(-1);
  if (!last || last.at>now || now-last.at>15*60_000) return;
  const target=last.at-86_400_000;
  const first=samples.filter(p=>p.at<=target && target-p.at<=10*60_000).at(-1);
  if(!first || !Number.isFinite(first.price) || !Number.isFinite(last.price) || first.price<=0 || last.price<=0) return;
  return {source:"xStocks",symbol,asOf:last.at,price:last.price,change:last.price/first.price-1};
}
