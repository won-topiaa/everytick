/**
 * A trader's fills and funding as Phoenix's API returns them, read into rows a person can read. Pure, tested against
 * rows recorded from the API on 18 Nov 2026.
 *
 * The History tab used to read fields the API does not send (`side`, `baseQty`): every fill showed no side, no size
 * and a price with fourteen decimals. A fill's side and size are the sign and the magnitude of `baseLotsDelta`.
 */
export interface Fill {
  t: number; symbol: string; side: "buy" | "sell"; size: number; price: number;
  /** profit taken by this fill, in dollars; null on a fill that only opened or added */
  pnl: number | null; fee: number | null; maker: boolean; signature: string | null;
}
export interface FundingRow { t: number; symbol: string; /** dollars: negative is paid, positive is received */ amount: number; size: number | null; ratePct: number | null; side: "long" | "short" | null }

/* eslint-disable @typescript-eslint/no-explicit-any */
const list = (v: any): any[] => (Array.isArray(v) ? v : Array.isArray(v?.data) ? v.data : Array.isArray(v?.events) ? v.events : Array.isArray(v?.items) ? v.items : []);
const num = (v: unknown): number | null => {
  if (typeof v !== "number" && (typeof v !== "string" || !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const time = (v: unknown): number => { const t = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(String(v || "")); return Number.isFinite(t) ? t : 0; };

export function readFills(payload: unknown): Fill[] {
  const out: Fill[] = [];
  for (const r of list(payload)) {
    const delta = num(r.baseLotsDelta) ?? (num(r.baseQty ?? r.size) != null ? (/(ask|sell|short)/i.test(String(r.side || "")) ? -1 : 1) * Math.abs(num(r.baseQty ?? r.size) as number) : null);
    const price = num(r.price ?? r.priceUsd), symbol = String(r.marketSymbol || r.symbol || "");
    if (!symbol || delta == null || delta === 0 || price == null) continue;
    const pnl = num(r.realizedPnl ?? r.pnl);
    out.push({
      t: time(r.timestamp ?? r.time), symbol, side: delta > 0 ? "buy" : "sell", size: Math.abs(delta), price,
      pnl: pnl != null && pnl !== 0 ? pnl : null, fee: num(r.fees ?? r.fee), maker: /maker/i.test(String(r.liquidity || "")),
      signature: typeof r.signature === "string" && r.signature.length > 40 ? r.signature : null,
    });
  }
  return out.sort((a, b) => b.t - a.t);
}

export function readFunding(payload: unknown): FundingRow[] {
  const out: FundingRow[] = [];
  for (const r of list(payload)) {
    const amount = num(r.fundingPayment ?? r.amount ?? r.payment), symbol = String(r.symbol || r.marketSymbol || "");
    if (!symbol || amount == null) continue;
    const side = String(r.positionSide || "").toLowerCase();
    const size = num(r.positionSize);
    out.push({ t: time(r.timestamp ?? r.time), symbol, amount, size: size == null ? null : Math.abs(size), ratePct: num(r.fundingRatePercentage), side: side === "long" || side === "short" ? side : null });
  }
  return out.sort((a, b) => b.t - a.t);
}

/** "14:05" today, "17 Nov 23:57" before today (the viewer's clock). */
export function whenText(t: number, now = Date.now()): string {
  if (!t) return "";
  const d = new Date(t), n = new Date(now), two = (x: number) => String(x).padStart(2, "0");
  const hm = two(d.getHours()) + ":" + two(d.getMinutes());
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return hm;
  return d.getDate() + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()] + " " + hm;
}
