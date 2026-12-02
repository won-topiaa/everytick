/**
 * Composable workspaces: a trader lays our widgets on a grid, binds each to a symbol or a link group, and
 * saves it as a tab. Templates are workspaces with a fixed id that get copied on open.
 */
export type WidgetKind = "lego" | "habits" | "lpyields" | "newsfront" | "chart" | "liquidity" | "traders" | "book" | "order" | "whales" | "liq" | "tokens" | "token" | "news" | "positions" | "swap" | "note" | "funding" | "movers" | "compare" | "tokenomics" | "company" | "releases" | "about" | "holders" | "pools" | "lp" | "wallet" | "signals" | "options" | "read" | "maker" | "optboard" | "risk" | "activity" | "stocks" | "markets" | "alerts" | "trades" | "summary" | "earn" | "points" | "referral" | "record" | "predict" | "talk" | "agent" | "plan";
export type LinkGroup = "a" | "b" | "c" | "d";
export interface Widget {
  id: string; kind: WidgetKind;
  x: number; y: number; w: number; h: number;
  symbol?: string;          // own symbol when not linked
  link?: LinkGroup | null;  // follows the workspace link group's symbol
  props?: Record<string, unknown>;
}
export interface Workspace {
  id: string; name: string; widgets: Widget[];
  links: Record<LinkGroup, string>;
  template?: string | null; createdAt: number; updatedAt: number;
}

export const LINK_COLORS: Record<LinkGroup, string> = { a: "#2563eb", b: "#d97706", c: "#7c3aed", d: "#db2777" };
/**
 * A group's colour as drawn, everywhere it appears (the group's chip in the bar, the dot on every block that follows
 * it): the board's own colour when it sets one (the OS's --os-link-*, lighter at night), else LINK_COLORS. The chip
 * and the dots used to take their colours from the two different places, so at night the bar's blue and a block's
 * blue were not the same blue — the one thing that says "these belong together".
 */
export const linkColor = (g: LinkGroup) => `var(--os-link-${g}, ${LINK_COLORS[g]})`;
export const COLS = 24;
export const ROW = 28;
/**
 * A board is one screen. The boards are drawn 22 to 26 rows tall (trading 25: a chart of 17 over positions of 8,
 * beside a ticket of 25; the portfolio 26), and the height of a row follows the window so those rows fill what is
 * left under the bar. With a fixed 28 px row a board was about 990 px tall whatever the window: on a 13-inch laptop
 * (about 650 px of page, the owner's) the chart ran off the bottom, the ticket's Buy and Sell were under the fold
 * and the positions were not on the screen at all. It had been verified only at 1440 x 900, where it also ran over.
 * A board drawn taller than 26 rows (a page of lists: Earn, News, a token) is a page and scrolls, at the same row.
 * Between 12 px (below that a block's head takes most of a short block) and the 28 px the boards were drawn at.
 */
export const SCREEN_ROWS: [number, number] = [22, 26], GRID_GAP = 6, ROW_MIN = 12;
/** how many rows a board's blocks reach down to */
export function rowsOf(widgets: { y: number; h: number }[]): number { return widgets.reduce((m, w) => Math.max(m, w.y + w.h), 0); }
export function rowFor(windowHeight: number, gridTop: number, boardRows = SCREEN_ROWS[1]): number {
  const n = Math.max(SCREEN_ROWS[0], Math.min(SCREEN_ROWS[1], boardRows || SCREEN_ROWS[1]));
  // n rows and the gaps between them, and one gap left under the last: n * row + (n - 1) * gap <= room - gap
  const room = windowHeight - gridTop;
  if (!(room > 0)) return ROW;
  return Math.max(ROW_MIN, Math.min(ROW, Math.floor((room / n - GRID_GAP) * 10) / 10));
}

export const WIDGETS: Record<WidgetKind, { title: string; blurb: string; w: number; h: number; minW?: number; minH?: number; symbol: boolean; /** shows a token: it follows a group when the group is on one, and a token picked in it moves the group */ token?: boolean }> = {
  chart: { title: "Chart", blurb: "Live Solana candles with average entry and liq lines", w: 18, h: 17, minW: 8, minH: 8, symbol: true },
  book: { title: "Order book", blurb: "Retired legacy perp order book", w: 6, h: 14, minW: 5, minH: 8, symbol: true },
  order: { title: "Order ticket", blurb: "1× Spot and 0% funding Prime cross-margin execution", w: 6, h: 18, minW: 6, minH: 12, symbol: true },
  positions: { title: "Positions", blurb: "Prime positions and 0.xyz unified cross-margin collateral", w: 18, h: 8, minW: 8, minH: 5, symbol: false },
  lego: { title: "Money-Lego Studio", blurb: "Compose, verify and execute multi-leg Solana strategies", w: 16, h: 22, minW: 10, minH: 12, symbol: false },
  habits: { title: "Spend-to-Own", blurb: "Turn daily spending and round-ups into stocks and yield", w: 12, h: 14, minW: 8, minH: 8, symbol: false },
  whales: { title: "Whales", blurb: "Large accounts on a market: positions and trades", w: 8, h: 10, symbol: true },
  liq: { title: "Liquidation map", blurb: "Where longs and shorts get liquidated", w: 8, h: 12, minW: 6, minH: 8, symbol: true },
  funding: { title: "Funding board", blurb: "Funding on every market, highest first", w: 8, h: 10, symbol: false },
  movers: { title: "Movers", blurb: "The biggest moves today, crypto and stocks", w: 8, h: 10, symbol: false },
  traders: { title: "Traders", blurb: "Wallets you follow and the largest perp traders, live", w: 7, h: 12, minW: 5, minH: 6, symbol: false },
  liquidity: { title: "Liquidity", blurb: "New pools, liquidity added and pulled, live", w: 8, h: 12, minW: 6, minH: 6, symbol: false },
  tokens: { title: "Tokens", blurb: "Top traded, trending, verified and launches by stage, with risk", w: 8, h: 14, symbol: false },
  token: { title: "Token", blurb: "One token: price, risk and a swap", w: 8, h: 14, minW: 6, minH: 10, symbol: false, token: true },
  swap: { title: "Swap", blurb: "Buy or sell any Solana token, at market or at a limit", w: 6, h: 10, minW: 5, minH: 9, symbol: false, token: true },
  news: { title: "News", blurb: "Headlines for the market", w: 8, h: 10, symbol: true },
  compare: { title: "Compare", blurb: "Up to four perps, stocks or tokens side by side", w: 12, h: 14, minW: 7, minH: 8, symbol: false },
  tokenomics: { title: "Tokenomics", blurb: "A token's supply, insiders, fees and locked value", w: 7, h: 16, minW: 6, minH: 10, symbol: false, token: true },
  company: { title: "Company", blurb: "A stock's earnings and valuation from its filings", w: 7, h: 11, minW: 6, minH: 7, symbol: true },
  releases: { title: "Releases", blurb: "CPI, jobs, the Fed: what is due and when", w: 7, h: 11, minW: 6, minH: 6, symbol: false },
  about: { title: "About a token", blurb: "Who issued a token and what they can still do to it", w: 7, h: 13, minW: 6, minH: 8, symbol: false, token: true },
  holders: { title: "Top holders", blurb: "Who holds the most of a token", w: 8, h: 13, minW: 6, minH: 8, symbol: false, token: true },
  pools: { title: "Liquidity", blurb: "Where a token trades and how deep each pool is", w: 8, h: 12, minW: 6, minH: 8, symbol: false, token: true },
  lp: { title: "Provide liquidity", blurb: "Earn fees in a token's Meteora pools", w: 8, h: 16, minW: 7, minH: 10, symbol: false, token: true },
  signals: { title: "Signals", blurb: "What just changed on a market, most important first", w: 7, h: 12, minW: 5, minH: 6, symbol: true },
  options: { title: "Options levels", blurb: "Call wall, put wall, gamma flip and expected move", w: 6, h: 9, minW: 4, minH: 6, symbol: true },
  read: { title: "Scout read", blurb: "The AI's read of a market or a token, from live figures", w: 7, h: 10, minW: 5, minH: 6, symbol: true },
  maker: { title: "Maker", blurb: "Quote both sides of a market from your own vault", w: 8, h: 18, minW: 6, minH: 10, symbol: true },
  optboard: { title: "Options board", blurb: "Every market with options, against its walls and gamma flip", w: 10, h: 12, minW: 6, minH: 10, symbol: false },
  risk: { title: "Token risk", blurb: "A token's audit: score, launch wallets, insiders", w: 7, h: 14, minW: 6, minH: 8, symbol: false, token: true },
  activity: { title: "Token activity", blurb: "Who is buying and selling a token right now", w: 7, h: 12, minW: 6, minH: 8, symbol: false, token: true },
  // what were pages of the old site: each is a block of the one screen now
  stocks: { title: "Stocks", blurb: "Every listed company: perp, tokenized share, earnings date", w: 8, h: 16, minW: 6, minH: 8, symbol: false },
  markets: { title: "Markets", blurb: "Live perpetuals: price, 24h move, volume, OI, and funding", w: 16, h: 16, minW: 10, minH: 8, symbol: false },
  alerts: { title: "Alerts", blurb: "Be told when a market reaches a price", w: 6, h: 11, minW: 5, minH: 7, symbol: true },
  trades: { title: "Large trades", blurb: "A token's biggest buys and sells, by wallet", w: 7, h: 13, minW: 6, minH: 8, symbol: false, token: true },
  record: { title: "Your record", blurb: "How your own trades went: by market, hour, hold, after a loss", w: 8, h: 16, minW: 6, minH: 9, symbol: false },
  summary: { title: "Account", blurb: "Collateral, PnL and exposure by market; what your wallet holds", w: 12, h: 14, minW: 8, minH: 8, symbol: false },
  earn: { title: "Earn", blurb: "Lend what is idle or borrow against it: rates and your balance", w: 14, h: 16, minW: 8, minH: 10, symbol: false },
  points: { title: "Points", blurb: "What your trading has earned, by week, and your rank", w: 12, h: 16, minW: 8, minH: 10, symbol: false },
  plan: { title: "Plan", blurb: "A plan built from a sentence: each leg now, and how to undo it", w: 8, h: 16, minW: 6, minH: 9, symbol: false },
  agent: { title: "Agent workspace", blurb: "Chart matches, research history and your personal wallet agent", w: 8, h: 19, minW: 5, minH: 9, symbol: true },
  talk: { title: "Talk", blurb: "A board for this token or market, with what each poster holds", w: 7, h: 14, minW: 5, minH: 8, symbol: true },
  lpyields: { title: "LP yields", blurb: "Solana liquidity pools by what providing to them has paid", w: 14, h: 18, minW: 8, minH: 10, symbol: false },
  newsfront: { title: "News front", blurb: "The day's stories: a lead, top stories, sections by subject", w: 24, h: 24, minW: 8, minH: 12, symbol: false },
  predict: { title: "Predict", blurb: "Polymarket and Kalshi events: buy Yes or No in USDC", w: 12, h: 18, minW: 7, minH: 10, symbol: false },
  referral: { title: "Referral", blurb: "Your link, who joined through it and what it earned", w: 8, h: 12, minW: 6, minH: 8, symbol: false },
  wallet: { title: "Wallet", blurb: "Any wallet: holdings, perps, profit; name it to follow it", w: 7, h: 12, minW: 5, minH: 7, symbol: false },
  note: { title: "Note", blurb: "Your own levels and plan", w: 6, h: 6, minW: 3, minH: 3, symbol: false },
};

/** Is this a block this version knows? A board made by a newer version (kept on the account, or shared) can hold one it does not. */
export function isBlock(kind: unknown): kind is WidgetKind {
  return typeof kind === "string" && Object.prototype.hasOwnProperty.call(WIDGETS, kind);
}

export function archivedBlock(kind: unknown) {
  return (
    kind === "read"
    || kind === "record"
    || kind === "agent"
    || kind === "book"
    || kind === "funding"
    || kind === "whales"
    || kind === "liq"
    || kind === "maker"
    || kind === "optboard"
    || kind === "options"
    || kind === "traders"
    || kind === "markets"
  );
}

export function availableBlock(kind: unknown): kind is WidgetKind {
  return isBlock(kind) && !archivedBlock(kind);
}

function currentLayout(ws: Workspace): Workspace {
  const hadArchived = ws.widgets.some((w) => archivedBlock(w.kind));
  const widgets = ws.widgets.filter((w) => !archivedBlock(w.kind));

  // Auto-heal returning browsers' cached Trade board (which previously had a 5-col perp orderbook) into full 18-col Zero-Perp layout.
  if (ws.template === "os-trade" && hadArchived) {
    const chart = widgets.find((w) => w.kind === "chart");
    const order = widgets.find((w) => w.kind === "order");
    const pos = widgets.find((w) => w.kind === "positions");
    if (chart && order) {
      const next: Widget[] = [
        { ...chart, x: 0, y: 0, w: 18, h: 17, link: "a" },
        { ...order, x: 18, y: 0, w: 6, h: 25, link: "a" },
        ...(pos ? [{ ...pos, x: 0, y: 17, w: 18, h: 8, link: null }] : []),
      ];
      return { ...ws, widgets: next };
    }
  }

  // Auto-heal returning browsers' cached Home board (which previously showed Perp markets + Perp funding) into Solana Spot + Equities + Macro.
  if (ws.template === "os-home" && hadArchived) {
    const rel = widgets.find((w) => w.kind === "releases");
    const tok = widgets.find((w) => w.kind === "tokens");
    const stk = widgets.find((w) => w.kind === "stocks");
    return {
      ...ws,
      widgets: [
        { id: tok?.id || uid(), kind: "tokens", x: 0, y: 0, w: 16, h: 24, link: null, props: { column: "all" } },
        { id: stk?.id || uid(), kind: "stocks", x: 16, y: 0, w: 8, h: 14, link: null },
        { id: rel?.id || uid(), kind: "releases", x: 16, y: 14, w: 8, h: 10, link: null },
      ],
    };
  }

  // Auto-upgrade only the factory two-block Predict layouts (side-by-side or stacked with 55px crushed News sliver),
  // preserving any trader-resized custom Predict board.
  if (ws.template === "os-predict" && widgets.length === 2) {
    const market = widgets.find((w) => w.kind === "predict" && w.x === 0 && w.y === 0 && ((w.w === 16 && w.h === 24) || (w.w === 24 && w.h === 24)));
    const news = widgets.find((w) => w.kind === "news" && ((w.x === 16 && w.y === 0 && w.w === 8 && w.h === 24) || (w.x === 0 && w.y === 24 && w.w === 24 && w.h === 8)));
    if (market && news) return { ...ws, widgets: [{ ...market, x: 0, y: 0, w: 24, h: 26, link: null }] };
  }
  // Upgrade only the original, unedited 3-column Spot layout into the unified Spot Explorer.
  if (ws.template === "os-spot" && widgets.length === 5) {
    const t0 = widgets.find(w => w.kind === "tokens" && w.x === 0 && w.y === 0 && w.w === 6 && w.h === 22);
    const t1 = widgets.find(w => w.kind === "tokens" && w.x === 6 && w.y === 0 && w.w === 6 && w.h === 22);
    const t2 = widgets.find(w => w.kind === "tokens" && w.x === 12 && w.y === 0 && w.w === 6 && w.h === 22);
    const swap = widgets.find(w => w.kind === "swap" && w.x === 18 && w.y === 0 && w.w === 6);
    const movers = widgets.find(w => w.kind === "movers" && w.x === 18 && w.w === 6);
    if (t0 && t1 && t2 && swap && movers) {
      return {
        ...ws,
        widgets: [
          { ...t0, x: 0, y: 0, w: 18, h: 24, props: { ...t0.props, column: "all" } },
          { ...swap, x: 18, y: 0, w: 6, h: 14 },
          { ...movers, x: 18, y: 14, w: 6, h: 10 },
        ],
      };
    }
  }
  // Auto-upgrade cached Lego/Earn desk so it fills cleanly without a 60px crushed LP sliver
  if (ws.template === "os-earn") {
    const lego = widgets.find((w) => w.kind === "lego");
    const earn = widgets.find((w) => w.kind === "earn");
    const hasCrushedLp = widgets.some((w) => w.kind === "lpyields" && w.y >= 24);
    if (!lego || hasCrushedLp) {
      return {
        ...ws,
        name: "Lego",
        widgets: [
          { id: lego?.id || uid(), kind: "lego", x: 0, y: 0, w: 16, h: 26, link: null },
          { id: earn?.id || uid(), kind: "earn", x: 16, y: 0, w: 8, h: 26, link: null },
        ],
      };
    }
  }
  // Upgrade cached factory Portfolio layouts so Account + Spend-to-Own + Positions fit cleanly with zero 230px void,
  // while preserving custom trader-resized Portfolio boards.
  if (ws.template === "os-portfolio") {
    const summary = widgets.find((w) => w.kind === "summary");
    const positions = widgets.find((w) => w.kind === "positions");
    const habits = widgets.find((w) => w.kind === "habits");
    const isFactoryTall = summary && summary.x === 0 && summary.y === 0 && summary.w === 24 && summary.h === 24;
    const isFactoryLegacy = summary && summary.x === 0 && summary.y === 0 && summary.w === 11 && summary.h === 14 && positions && positions.x === 11 && positions.w === 13;
    if (isFactoryTall || isFactoryLegacy) {
      return {
        ...ws,
        widgets: [
          { ...summary, x: 0, y: 0, w: 24, h: 15, link: null },
          { id: habits?.id || uid(), kind: "habits", x: 0, y: 15, w: 12, h: 11, link: null },
          { id: positions?.id || uid(), kind: "positions", x: 12, y: 15, w: 12, h: 11, link: null },
        ],
      };
    }
  }
  return widgets.length === ws.widgets.length ? ws : { ...ws, widgets };
}

/** A block's facts, also for a kind this version does not know (it is kept on the board and drawn as a notice). */
const UNKNOWN = { title: "Block", blurb: "", w: 6, h: 8, symbol: false } as (typeof WIDGETS)[WidgetKind];
export function specOf(kind: unknown): (typeof WIDGETS)[WidgetKind] {
  return isBlock(kind) ? WIDGETS[kind] : UNKNOWN;
}

/**
 * The bar length the blocks of one market share. The live stream is per market and bar length, so a book or an
 * order block beside a chart of the same market listens on the chart's stream instead of opening a second one
 * (and asking for a second set of candles). The first chart of that market on the board decides; with none, a minute.
 */
export function chartInterval(stored: unknown): number {
  const sec = Number(stored);
  return Number.isFinite(sec) && sec > 0 ? Math.min(sec, 604800) : 300;
}

export function barSecFor(ws: Pick<Workspace, "widgets" | "links">, symbol: string): number {
  for (const w of ws.widgets) {
    if (w.kind !== "chart" || ((w.link ? ws.links[w.link] : w.symbol) || "SOL") !== symbol) continue;
    const sec = Number(w.props?.interval) || 300;
    if (sec > 0) return chartInterval(sec);
  }
  return 60;
}

export const uid = () => Math.random().toString(36).slice(2, 9);

export function blank(name = "My workspace"): Workspace {
  const now = Date.now();
  return { id: "ws-" + uid(), name, widgets: [], links: { a: "SOL", b: "BTC", c: "ETH", d: "HYPE" }, createdAt: now, updatedAt: now, template: null };
}

/** Starter layouts. Copied, never edited in place. */
export const TEMPLATES: { id: string; name: string; blurb: string; tags: string[]; build: () => Workspace }[] = [
  {
    id: "scalper", name: "Perps Scalper", blurb: "Chart + book on one market, whales and liq map beside it, positions below.", tags: ["perps", "fast"],
    build: () => ({ ...blank("Perps Scalper"), template: "scalper", widgets: [
      { id: uid(), kind: "chart", x: 0, y: 0, w: 12, h: 14, link: "a" },
      { id: uid(), kind: "book", x: 12, y: 0, w: 5, h: 14, link: "a" },
      { id: uid(), kind: "liq", x: 17, y: 0, w: 7, h: 14, link: "a" },
      { id: uid(), kind: "positions", x: 0, y: 14, w: 12, h: 8, link: null },
      { id: uid(), kind: "whales", x: 12, y: 14, w: 12, h: 8, link: "a" },
    ] }),
  },
  {
    id: "whales", name: "Whale Watch", blurb: "Flow first: whales on three markets, liquidation maps, funding board, news.", tags: ["whales", "liquidations"],
    build: () => ({ ...blank("Whale Watch"), template: "whales", links: { a: "SOL", b: "BTC", c: "ETH", d: "HYPE" }, widgets: [
      { id: uid(), kind: "whales", x: 0, y: 0, w: 8, h: 11, link: "a" },
      { id: uid(), kind: "whales", x: 8, y: 0, w: 8, h: 11, link: "b" },
      { id: uid(), kind: "whales", x: 16, y: 0, w: 8, h: 11, link: "c" },
      { id: uid(), kind: "liq", x: 0, y: 11, w: 8, h: 12, link: "a" },
      { id: uid(), kind: "funding", x: 8, y: 11, w: 8, h: 12, link: null },
      { id: uid(), kind: "news", x: 16, y: 11, w: 8, h: 12, link: "a" },
    ] }),
  },
  {
    id: "sniper", name: "Token Sniper", blurb: "Three launch columns, a token card and a swap ticket, SOL chart for the macro.", tags: ["tokens", "memecoins"],
    build: () => ({ ...blank("Token Sniper"), template: "sniper", widgets: [
      { id: uid(), kind: "tokens", x: 0, y: 0, w: 6, h: 22, link: null, props: { column: "fresh" } },
      { id: uid(), kind: "tokens", x: 6, y: 0, w: 6, h: 22, link: null, props: { column: "stretch" } },
      { id: uid(), kind: "tokens", x: 12, y: 0, w: 6, h: 22, link: null, props: { column: "migrated" } },
      { id: uid(), kind: "swap", x: 18, y: 0, w: 6, h: 11, link: null },
      { id: uid(), kind: "chart", x: 18, y: 11, w: 6, h: 11, symbol: "SOL", link: null },
    ] }),
  },
  {
    id: "stocks", name: "Stocks Desk", blurb: "NVDA and TSLA charts, movers across equities, news and your positions.", tags: ["stocks"],
    build: () => ({ ...blank("Stocks Desk"), template: "stocks", links: { a: "NVDA", b: "TSLA", c: "SPY", d: "AAPL" }, widgets: [
      { id: uid(), kind: "chart", x: 0, y: 0, w: 9, h: 12, link: "a" },
      { id: uid(), kind: "chart", x: 9, y: 0, w: 9, h: 12, link: "b" },
      { id: uid(), kind: "movers", x: 18, y: 0, w: 6, h: 12, link: null, props: { only: "stocks" } },
      { id: uid(), kind: "news", x: 0, y: 12, w: 9, h: 9, link: "a" },
      { id: uid(), kind: "positions", x: 9, y: 12, w: 9, h: 9, link: null },
      { id: uid(), kind: "note", x: 18, y: 12, w: 6, h: 9, link: null, props: { text: "Earnings this week:\n" } },
    ] }),
  },
  {
    id: "research", name: "Research Desk", blurb: "Compare stocks, perps and tokens on fundamentals; filings, tokenomics, the macro calendar and news beside the chart.", tags: ["research", "stocks", "tokens"],
    build: () => ({ ...blank("Research Desk"), template: "research", links: { a: "NVDA", b: "SOL", c: "BTC", d: "TSLA" }, widgets: [
      { id: uid(), kind: "chart", x: 0, y: 0, w: 10, h: 12, link: "a" },
      { id: uid(), kind: "company", x: 10, y: 0, w: 7, h: 12, link: "a" },
      { id: uid(), kind: "tokenomics", x: 17, y: 0, w: 7, h: 24, link: null, props: { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" } },
      { id: uid(), kind: "compare", x: 0, y: 12, w: 10, h: 12, link: "a", props: { items: ["NVDA", "TSLA", "SOL", "tk:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"] } },
      { id: uid(), kind: "releases", x: 10, y: 12, w: 7, h: 6, link: null },
      { id: uid(), kind: "news", x: 10, y: 18, w: 7, h: 6, link: "a" },
    ] }),
  },
];

// ---- storage (local for now; server sync is the next step) ----
const INDEX = "et-ws-index";
const KEY = (id: string) => "et-ws:" + id;
export function listWorkspaces(): { id: string; name: string; updatedAt: number }[] {
  try { return JSON.parse(localStorage.getItem(INDEX) || "[]"); } catch { return []; }
}
export function loadWorkspace(id: string): Workspace | null {
  try { const raw = localStorage.getItem(KEY(id)); return raw ? currentLayout(JSON.parse(raw)) : null; } catch { return null; }
}
export function saveWorkspace(ws: Workspace) {
  ws.updatedAt = Date.now();
  try {
    localStorage.setItem(KEY(ws.id), JSON.stringify(ws));
    const idx = listWorkspaces().filter((w) => w.id !== ws.id);
    idx.unshift({ id: ws.id, name: ws.name, updatedAt: ws.updatedAt });
    localStorage.setItem(INDEX, JSON.stringify(idx.slice(0, 50)));
  } catch { /* storage full */ }
}
export function deleteWorkspace(id: string) {
  try { localStorage.removeItem(KEY(id)); localStorage.setItem(INDEX, JSON.stringify(listWorkspaces().filter((w) => w.id !== id))); } catch { /* ignore */ }
}
export function fromTemplate(id: string): Workspace | null {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return null;
  const ws = t.build();
  saveWorkspace(ws);
  return ws;
}
/** Share: the whole workspace in the URL hash (no server needed yet). */
export function encodeShare(ws: Workspace) { return btoa(unescape(encodeURIComponent(JSON.stringify({ ...currentLayout(ws), id: undefined })))); }
export function decodeShare(s: string): Workspace | null {
  try { const j = JSON.parse(decodeURIComponent(escape(atob(s)))); return currentLayout({ ...blank(j.name || "Shared workspace"), ...j, id: "ws-" + uid() }); } catch { return null; }
}
