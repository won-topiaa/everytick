import type { TrenchTab } from "../features/trench/model/trench";

export const TERMINAL = "/os";
export const tabHref = (tab: TrenchTab) => tab === "trenches" ? TERMINAL : `${TERMINAL}?tab=${tab}`;
export const shareHref = (mint: string) => tabHref("stocks") + "&token=" + encodeURIComponent(mint);
const unavailable = (name: string) => TERMINAL + "?unavailable=" + encodeURIComponent(name);

export const SEARCH_PAGES = [
  { label: "Trenches", hint: "New and graduating tokens", href: tabHref("trenches"), words: "trenches terminal launches migrated" },
  { label: "Explore", hint: "Browse tokens and watchlists", href: tabHref("explore"), words: "explore spot tokens memecoins trending watchlist" },
  { label: "Stocks & Pre-IPO", hint: "Find tokenized equities", href: tabHref("stocks"), words: "stocks equities shares pre-ipo" },
  { label: "Wallet Tracker", hint: "Follow wallet activity", href: tabHref("wallets"), words: "wallets monitor tracker" },
  { label: "X Callouts", hint: "See recent callouts", href: tabHref("callouts"), words: "callouts x" },
  { label: "Portfolio", hint: "View wallet holdings and PnL", href: tabHref("portfolio"), words: "portfolio account positions holdings pnl balance" },
  { label: "Intent Engine", hint: "Describe a trading intent", href: "/intent", words: "intent engine" },
];

/** Bookmarks keep working when a destination exists. Retired destinations get an explanation, not a substitute. */
export const OLD_PAGES: Readonly<Record<string, string>> = {
  "/home": tabHref("explore"), "/flow": tabHref("explore"), "/tokens": tabHref("explore"),
  "/stocks": tabHref("stocks"),
  "/portfolio": tabHref("portfolio"), "/account": tabHref("portfolio"), "/positions": tabHref("portfolio"),
  "/earn": unavailable("Earn"), "/vault": unavailable("Vaults"),
  "/predict": unavailable("Predict"),
  "/points": unavailable("Points"), "/rewards": unavailable("Rewards"), "/referral": unavailable("Referral"),
  "/markets": unavailable("Markets"), "/liquidations": unavailable("Liquidations"), "/alerts": unavailable("Alerts"),
};

/** Adapter for the older workspace component (features/os); the deployed Trench UI uses parseTerminalRoute. */
export type Landing = { board: string; section?: "staking"; market?: string } | { add: string } | { market: string } | { token: string };
export function landingOf(href: string | null | undefined): Landing | null {
  if (!href || !href.startsWith("/") || href.startsWith("//")) return null;
  const cut = href.split("#")[0], at = cut.indexOf("?");
  let path = at < 0 ? cut : cut.slice(0, at);
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  const mint = /^\/t\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (mint) return { token: mint[1] };
  const to = Object.prototype.hasOwnProperty.call(OLD_PAGES, path) ? OLD_PAGES[path] : path === TERMINAL ? cut : null;
  if (!to) return null;
  const q = new URLSearchParams(to.split("?")[1] || "");
  const tab = q.get("tab");
  const board = q.get("board") || (tab === "explore" ? "spot" : tab), add = q.get("add"), market = q.get("market"), token = q.get("token");
  if (board === "stocks" && market && /^[a-z0-9][a-z0-9.-]{0,14}$/i.test(market)) return { board, market: market.toUpperCase() };
  if (board === "earn" && href.endsWith("#staking")) return { board, section: "staking" };
  return board ? { board } : add ? { add } : token ? { token } : market ? { market } : null;
}
/** a perp market, opened in the terminal */
export const marketHref = (symbol: string) => TERMINAL + "?market=" + encodeURIComponent(symbol);

export type MenuKey = "trenches" | "explore" | "stocks" | "portfolio";
export interface MenuItem { key: MenuKey; label: string; href: string; pages: readonly string[] }

export const MENU: readonly MenuItem[] = [
  { key: "trenches", label: "Trenches", href: tabHref("trenches"), pages: ["trade"] },
  { key: "explore", label: "Explore", href: tabHref("explore"), pages: ["home", "tokens", "token"] },
  { key: "stocks", label: "Stocks & Pre-IPO", href: tabHref("stocks"), pages: ["stocks"] },
  { key: "portfolio", label: "Portfolio", href: tabHref("portfolio"), pages: ["portfolio", "account", "positions"] },
];

/** Which entry is lit on a page. */
export function menuFor(page: string): MenuKey | null {
  return MENU.find((m) => m.pages.includes(page))?.key ?? null;
}

/**
 * Tools: what is about the market as a whole, not about one asset. A tool that lives in the terminal as a tab has
 * `view` (the tab's kind); the others are pages.
 */
export type ToolView = "board" | "releases" | "venues" | "maker" | "new";
export interface ToolItem { label: string; hint: string; href: string; view?: ToolView }

export const TOOLS: readonly ToolItem[] = [
  ...SEARCH_PAGES.filter(p => [tabHref("wallets"), tabHref("callouts"), "/intent"].includes(p.href)),
];

export const ACCOUNT: readonly { label: string; href: string }[] = [
  { label: "Account", href: tabHref("portfolio") },
];

/** `?tab=<view>` on the terminal's address: the view to open, or null for anything else. */
export function toolView(tab: string | null | undefined): ToolView | "earn" | null {
  return tab === "board" || tab === "releases" || tab === "venues" || tab === "maker" || tab === "new" || tab === "earn" ? tab : null;
}
