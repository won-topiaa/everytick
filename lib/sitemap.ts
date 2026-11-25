/**
 * The site's menu, in one place. The same five entries on a desktop's top bar and a phone's bottom bar: a trader
 * picks what to trade (perps, spot tokens, stocks), where money earns (Earn) and what is held (Portfolio).
 * Before this the desktop said Trade / Portfolio / Points and the phone Home / Perps / Tokens / Stocks / Account:
 * two menus, and on a desktop no way to Tokens or Stocks at all.
 *
 * `pages` are the page keys (what a route passes to <Frame page=…>) that light the entry up.
 */
/**
 * The terminal: boards of blocks (features/os), the one screen of the product. It took the old terminal's place on
 * 2026-11-13 and the rest on 2026-11-14: Home, Spot, Stocks and Portfolio are boards of it (`placeHref`), a token is
 * a market of it, and the tools that were tabs of the old terminal are blocks (`?add=`). The old address (/trade)
 * answers by sending every link people kept to the same thing here.
 */
export const TERMINAL = "/os";
/** a place of the product, opened as a board of the terminal */
export type PlaceKey = "home" | "spot" | "stocks" | "portfolio" | "earn" | "predict" | "points" | "news" | "agent";
export const placeHref = (place: PlaceKey) => TERMINAL + "?board=" + place;

/**
 * The pages the site had, and where each lives on the one screen: a board (a place) or a block added to the board
 * shown. The page files redirect by this table, and inside the terminal a link to any of them is taken in place
 * (features/os/Os.tsx), so nothing a block links to leaves the screen.
 */
export const OLD_PAGES: Readonly<Record<string, string>> = {
  "/home": placeHref("home"), "/flow": placeHref("home"),
  "/tokens": placeHref("spot"),
  "/stocks": placeHref("stocks"),
  "/portfolio": placeHref("portfolio"), "/account": placeHref("portfolio"), "/positions": placeHref("portfolio"),
  "/earn": placeHref("earn"), "/vault": placeHref("earn"),
  "/predict": placeHref("predict"),
  "/points": placeHref("points"), "/rewards": placeHref("points"), "/referral": placeHref("points"),
  "/markets": TERMINAL + "?add=markets",
  "/liquidations": TERMINAL + "?add=liq",
  "/alerts": TERMINAL + "?add=alerts",
};

/** What a link asks of the terminal: a board, a block, a market or a token. Null: the link leads somewhere else. */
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
  const board = q.get("board"), add = q.get("add"), market = q.get("market"), token = q.get("token");
  if (board === "stocks" && market && /^[a-z0-9][a-z0-9.-]{0,14}$/i.test(market)) return { board, market: market.toUpperCase() };
  if (board === "earn" && href.endsWith("#staking")) return { board, section: "staking" };
  return board ? { board } : add ? { add } : token ? { token } : market ? { market } : null;
}
/** a perp market, opened in the terminal */
export const marketHref = (symbol: string) => TERMINAL + "?market=" + encodeURIComponent(symbol);

export type MenuKey = "perps" | "spot" | "stocks" | "earn" | "predict" | "portfolio";
export interface MenuItem { key: MenuKey; label: string; href: string; pages: readonly string[] }

export const MENU: readonly MenuItem[] = [
  { key: "perps", label: "Perps", href: TERMINAL, pages: ["trade", "markets", "positions", "liquidations"] },
  { key: "spot", label: "Spot", href: placeHref("spot"), pages: ["tokens", "token"] },
  { key: "stocks", label: "Stocks", href: placeHref("stocks"), pages: ["stocks"] },
  { key: "earn", label: "Earn", href: placeHref("earn"), pages: ["earn"] },
  { key: "predict", label: "Predict", href: placeHref("predict"), pages: ["predict"] },
  { key: "portfolio", label: "Portfolio", href: placeHref("portfolio"), pages: ["portfolio", "account"] },
];

/** Which entry is lit on a page; none on Home, Points and the rest of the account pages. */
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
  { label: "All perp markets", hint: "Every perp market in one table, with the venues that list it", href: TERMINAL + "?add=markets" },
  { label: "Options board", hint: "Every market against its options levels", href: TERMINAL + "?add=optboard" },
  { label: "Releases", hint: "CPI, jobs, the Fed: what is ahead and how price moved", href: TERMINAL + "?add=releases" },
  { label: "Compare venues", hint: "Phoenix, Jupiter and GMX side by side", href: TERMINAL + "?add=venues" },
  { label: "Liquidations", hint: "Where tracked positions get liquidated", href: TERMINAL + "?add=liq" },
  { label: "Maker", hint: "Quote both sides of a market", href: TERMINAL + "?add=maker" },
  { label: "Boards", hint: "Your own grid of charts and blocks", href: TERMINAL },
  { label: "Price alerts", hint: "Be told when a price is reached", href: TERMINAL + "?add=alerts" },
];

export const ACCOUNT: readonly { label: string; href: string }[] = [
  { label: "Account", href: placeHref("portfolio") },
  { label: "Points", href: placeHref("points") },
  { label: "Referral", href: placeHref("points") },
];

/** `?tab=<view>` on the terminal's address: the view to open, or null for anything else. */
export function toolView(tab: string | null | undefined): ToolView | "earn" | null {
  return tab === "board" || tab === "releases" || tab === "venues" || tab === "maker" || tab === "new" || tab === "earn" ? tab : null;
}
