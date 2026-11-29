export interface TradePrefs {
  confirmMarket: boolean;
  confirmLimit: boolean;
  copilotOn: boolean;
  hotkeysOn: boolean;
  liqAlertsOn: boolean;
  slippagePct: string;
  speed: "standard" | "fast";
}

export const DEFAULT_TRADE_PREFS: TradePrefs = {
  confirmMarket: false,
  confirmLimit: false,
  copilotOn: true,
  hotkeysOn: true,
  liqAlertsOn: true,
  slippagePct: "1",
  speed: "standard",
};

const PREFS_KEY = "et-trade-prefs-v1";

export function normalizeSlippagePct(raw: string): string {
  const cleaned = String(raw || "").replace(/[^\d.]/g, "");
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return "1";
  const clamped = Math.min(5, Math.max(0.05, n));
  return String(Number(clamped.toFixed(2)));
}

export function slippageFraction(pctStr: string): number {
  const n = Number(pctStr);
  if (!Number.isFinite(n) || n <= 0) return 0.01;
  return Math.min(0.05, Math.max(0.0005, n / 100));
}

export function shouldConfirmOrder(
  prefs: Pick<TradePrefs, "confirmMarket" | "confirmLimit">,
  orderType: "market" | "limit" | "stop" | "stop-limit" | "trailing" | "twap" | "scale" | "chase" | "swarm",
): boolean {
  if (orderType === "market" || orderType === "twap") return prefs.confirmMarket;
  if (orderType === "limit" || orderType === "stop" || orderType === "stop-limit" || orderType === "trailing" || orderType === "scale") return prefs.confirmLimit;
  return false;
}

export function readTradePrefs(): TradePrefs {
  if (typeof window === "undefined") return { ...DEFAULT_TRADE_PREFS };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") as Partial<TradePrefs>;
    const legacySlip = localStorage.getItem("et-slippage");
    const legacySpeed = localStorage.getItem("et-speed");
    const legacyLiq = localStorage.getItem("et-liq-on");
    return {
      confirmMarket: typeof raw.confirmMarket === "boolean" ? raw.confirmMarket : DEFAULT_TRADE_PREFS.confirmMarket,
      confirmLimit: typeof raw.confirmLimit === "boolean" ? raw.confirmLimit : DEFAULT_TRADE_PREFS.confirmLimit,
      copilotOn: typeof raw.copilotOn === "boolean" ? raw.copilotOn : DEFAULT_TRADE_PREFS.copilotOn,
      hotkeysOn: typeof raw.hotkeysOn === "boolean" ? raw.hotkeysOn : DEFAULT_TRADE_PREFS.hotkeysOn,
      liqAlertsOn:
        typeof raw.liqAlertsOn === "boolean"
          ? raw.liqAlertsOn
          : legacyLiq != null
            ? legacyLiq !== "0"
            : DEFAULT_TRADE_PREFS.liqAlertsOn,
      slippagePct: typeof raw.slippagePct === "string" && raw.slippagePct
        ? normalizeSlippagePct(raw.slippagePct)
        : legacySlip
          ? normalizeSlippagePct(legacySlip)
          : DEFAULT_TRADE_PREFS.slippagePct,
      speed:
        raw.speed === "fast" || raw.speed === "standard"
          ? raw.speed
          : legacySpeed === "fast"
            ? "fast"
            : DEFAULT_TRADE_PREFS.speed,
    };
  } catch {
    return { ...DEFAULT_TRADE_PREFS };
  }
}

export function writeTradePrefs(patch: Partial<TradePrefs>): TradePrefs {
  const cur = readTradePrefs();
  const next: TradePrefs = {
    ...cur,
    ...patch,
    slippagePct: patch.slippagePct !== undefined ? normalizeSlippagePct(patch.slippagePct) : cur.slippagePct,
  };
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      localStorage.setItem("et-slippage", next.slippagePct);
      localStorage.setItem("et-speed", next.speed);
      localStorage.setItem("et-liq-on", next.liqAlertsOn ? "1" : "0");
      window.dispatchEvent(new Event("et-trade-prefs"));
    } catch {
      /* storage unavailable */
    }
  }
  return next;
}
