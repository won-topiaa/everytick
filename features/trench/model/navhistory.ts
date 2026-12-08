import type { TrenchTab } from "./trench";

export interface TerminalRoute {
  tab: TrenchTab;
  token: string | null;
}

export function parseTerminalTab(raw: string | null | undefined): TrenchTab {
  const t = (raw || "").trim().toLowerCase();
  if (t === "stocks") return "stocks";
  if (t === "explore" || t === "spot" || t === "home") return "explore";
  if (t === "wallets" || t === "monitor") return "wallets";
  if (t === "callouts") return "callouts";
  if (t === "portfolio") return "portfolio";
  return "trenches";
}

export function parseTerminalRoute(search: string): TerminalRoute {
  const sp = new URLSearchParams(search);
  const tab = parseTerminalTab(sp.get("tab") || sp.get("board"));
  const rawToken = (sp.get("token") || "").trim();
  const token = rawToken.length >= 32 ? rawToken : null;
  return { tab, token };
}

export function buildTerminalHref(pathname: string, search: string, route: TerminalRoute): string {
  const sp = new URLSearchParams(search);
  sp.delete("board");
  if (route.tab === "trenches") sp.delete("tab");
  else sp.set("tab", route.tab);
  if (route.token) sp.set("token", route.token);
  else sp.delete("token");
  const qs = sp.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export function sameTerminalRoute(a: TerminalRoute, b: TerminalRoute): boolean {
  return a.tab === b.tab && (a.token || null) === (b.token || null);
}

export function readHistoryStep(state: unknown): number {
  if (state && typeof state === "object" && "__etStep" in state) {
    const step = (state as { __etStep?: unknown }).__etStep;
    if (typeof step === "number" && Number.isFinite(step) && step >= 0) return step;
  }
  return 0;
}
