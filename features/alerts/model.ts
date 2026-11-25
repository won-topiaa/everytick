/**
 * Price alerts: "tell me when SOL is above 80". Kept in this browser (`et-alerts`), watched while the terminal is
 * open, said once as a notice and then removed. Pure: the block (features/alerts/AlertsBlock.tsx) and the watcher
 * (features/terminal/Providers.tsx) both go through here, so a paused alert is paused for both.
 */
export interface Alert { id: string; symbol: string; price: number; dir: "above" | "below"; label?: string; active?: boolean }
export const ALERTS_KEY = "et-alerts";
export const ALERTS_MAX = 50;

/** What storage holds, as alerts: anything that is not one is dropped. */
export function parseAlerts(raw: string | null | undefined): Alert[] {
  let v: unknown;
  try { v = JSON.parse(raw || "[]"); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v.filter((a): a is Alert => !!a && typeof a === "object" && typeof (a as Alert).id === "string" && typeof (a as Alert).symbol === "string"
    && Number.isFinite((a as Alert).price) && (a as Alert).price > 0 && ((a as Alert).dir === "above" || (a as Alert).dir === "below")).slice(0, ALERTS_MAX);
}

/** The side an alert at this price is on, seen from the price now: above it, or below it. */
export function sideOf(price: number, now: number | null | undefined): "above" | "below" {
  return now != null && Number.isFinite(now) && price < now ? "below" : "above";
}

/** Why this alert cannot be set, or null when it can. */
export function alertProblem(list: Alert[], symbol: string, price: number, dir: "above" | "below", now?: number | null): string | null {
  if (!symbol) return "Pick a market";
  if (!Number.isFinite(price) || price <= 0) return "Enter a price";
  if (list.length >= ALERTS_MAX) return "You have " + ALERTS_MAX + " alerts: remove one first";
  if (list.some((a) => a.symbol === symbol && a.price === price && a.dir === dir)) return "You already have this alert";
  if (now != null && Number.isFinite(now) && (dir === "above" ? now >= price : now <= price)) return symbol + " is already " + dir + " " + price;
  return null;
}

export function addAlert(list: Alert[], a: Alert): Alert[] { return [...list, a]; }
export function removeAlert(list: Alert[], id: string): Alert[] { return list.filter((a) => a.id !== id); }
export function pauseAlert(list: Alert[], id: string): Alert[] { return list.map((a) => (a.id === id ? { ...a, active: a.active === false } : a)); }

/** Against the prices now: the alerts that are reached (said and removed) and the ones that stay. A paused alert stays. */
export function due(list: Alert[], priceOf: (symbol: string) => number | null | undefined): { hit: { alert: Alert; price: number }[]; left: Alert[] } {
  const hit: { alert: Alert; price: number }[] = [], left: Alert[] = [];
  for (const a of list) {
    const price = priceOf(a.symbol);
    if (a.active === false || price == null || !Number.isFinite(price)) { left.push(a); continue; }
    if (a.dir === "above" ? price >= a.price : price <= a.price) hit.push({ alert: a, price }); else left.push(a);
  }
  return { hit, left };
}

/** An alert in words: "SOL above 80". */
export function alertWords(a: Alert): string { return a.label || a.symbol + " " + a.dir + " " + a.price; }
