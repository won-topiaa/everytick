import type { TrenchTab } from "./trench";

export interface TerminalRoute {
  tab: TrenchTab;
  token: string | null;
  unavailable?: string;
}

export function parseTerminalTab(raw: string | null | undefined): TrenchTab | null {
  const t = (raw || "").trim().toLowerCase();
  if (!t || t === "trenches") return "trenches";
  if (t === "stocks") return "stocks";
  if (t === "explore" || t === "spot" || t === "home") return "explore";
  if (t === "wallets" || t === "monitor") return "wallets";
  if (t === "callouts") return "callouts";
  if (t === "portfolio") return "portfolio";
  return null;
}

export function parseTerminalRoute(search: string): TerminalRoute {
  const sp = new URLSearchParams(search);
  const rawTab = sp.get("tab") || sp.get("board");
  const tab = parseTerminalTab(rawTab);
  const unavailable = (name: string): TerminalRoute => ({tab: tab ?? "trenches", token: null, unavailable: name});
  const label = (value: string | null) => value?.trim().slice(0, 80) || "Unnamed destination";
  if (sp.has("unavailable")) return unavailable(label(sp.get("unavailable")));
  if (sp.has("ws")) return unavailable("Shared workspace");
  if (sp.has("add")) return unavailable(`Tool: ${label(sp.get("add"))}`);
  if (sp.has("venue")) return unavailable(`Perpetual market: ${label(sp.get("venue"))}`);
  if (sp.has("market")) return unavailable(`${tab === "stocks" ? "Stock ticker link (no mint address)" : "Perpetual market"}: ${label(sp.get("market"))}`);
  if (!tab) return unavailable(`Board: ${label(rawTab)}`);
  const token = (sp.get("token") ?? sp.get("spot"))?.trim();
  if (token != null && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(token)) return unavailable("Invalid token mint");
  return { tab, token: token ?? null };
}

export function buildTerminalHref(pathname: string, search: string, route: TerminalRoute): string {
  const sp = new URLSearchParams(search);
  if (route.unavailable) return pathname + (search ? "?" + sp.toString() : "");
  for (const key of ["board", "spot", "market", "venue", "ws", "add", "unavailable"]) sp.delete(key);
  if (route.tab === "trenches") sp.delete("tab");
  else sp.set("tab", route.tab);
  if (route.token) sp.set("token", route.token);
  else sp.delete("token");
  const qs = sp.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export function sameTerminalRoute(a: TerminalRoute, b: TerminalRoute): boolean {
  return a.tab === b.tab && a.token === b.token && a.unavailable === b.unavailable;
}

export function readHistoryStep(state: unknown): number {
  if (state && typeof state === "object" && "__etStep" in state) {
    const step = (state as { __etStep?: unknown }).__etStep;
    if (typeof step === "number" && Number.isFinite(step) && step >= 0) return step;
  }
  return 0;
}
