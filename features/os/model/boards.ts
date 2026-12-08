/**
 * Boards of the new terminal. A board is a workspace (features/workspace/model.ts): blocks on a 24-column grid,
 * stored on this device, shared as a link. Nothing here is a second engine; this is what the terminal adds:
 * the board a first visit opens on, a copy of a board under a name that is free, and which board to show when
 * the one on screen is deleted.
 */
import { TEMPLATES, WIDGETS, blank, uid, type WidgetKind, type Workspace } from "../../workspace/model.ts";
import { tokenId } from "../../workspace/marketid.ts";

const TRADE_SLOTS = [{ x: 0, y: 0, w: 13, h: 17 }, { x: 13, y: 0, w: 5, h: 17 }, { x: 18, y: 0, w: 6, h: 25 }, { x: 0, y: 17, w: 11, h: 8 }, { x: 11, y: 17, w: 7, h: 8 }];

/** The board a first visit opens on: the perp screen as blocks. Chart, book and ticket on one market, positions and whales under them. */
export function tradeBoard(): Workspace {
  return { ...blank("Trade"), template: "os-trade", widgets: [
    { id: uid(), kind: "chart", x: 0, y: 0, w: 13, h: 17, link: "a" },
    { id: uid(), kind: "book", x: 13, y: 0, w: 5, h: 17, link: "a" },
    { id: uid(), kind: "order", x: 18, y: 0, w: 6, h: 25, link: "a" },
    { id: uid(), kind: "positions", x: 0, y: 17, w: 11, h: 8, link: null },
    { id: uid(), kind: "whales", x: 11, y: 17, w: 7, h: 8, link: "a" },
  ] };
}

/**
 * A token's board: the same anatomy as the perp screen (the chart top left, the ticket down the right), with what a
 * token needs under and beside the chart. Every block follows group A, which is on the token; picking another
 * token in any of them moves the whole board. One such board is kept and reused (`tokenBoardIn`).
 */
export function tokenBoard(mint: string, name = "Token"): Workspace {
  const ws = blank(name);
  return { ...ws, template: "os-token", links: { ...ws.links, a: tokenId(mint) }, widgets: [
    { id: uid(), kind: "chart", x: 0, y: 0, w: 12, h: 17, link: "a" },
    { id: uid(), kind: "read", x: 12, y: 0, w: 6, h: 8, link: "a" },
    { id: uid(), kind: "pools", x: 12, y: 8, w: 6, h: 9, link: "a" },
    { id: uid(), kind: "order", x: 18, y: 0, w: 6, h: 25, link: "a" },
    { id: uid(), kind: "holders", x: 0, y: 17, w: 12, h: 8, link: "a" },
    { id: uid(), kind: "about", x: 12, y: 17, w: 6, h: 8, link: "a" },
    // what people holding it are saying, under the chart (owner, 17 Nov: a board for every token, like a brokerage's)
    { id: uid(), kind: "talk", x: 0, y: 25, w: 12, h: 13, link: "a" },
  ] };
}

/**
 * The board an intent's plan opens on (intent spec B5): the Plan block first (the intent, each leg's state, the one
 * action that undoes it), the asset's chart beside it, and each leg's own block: Positions for a perp, Earn for a
 * deposit or xSOL, Funding for a funding harvest; Talk for the asset. Named after the intent ("SOL 2× · no liq").
 */
export function intentBoard(o: { name: string; planId: string; asset: string; perp: boolean; earn: boolean; neutral: boolean }): Workspace {
  const ws = blank(o.name);
  const chart = o.asset !== "USD";
  // a perp leg waits on its ticket to be signed: the ticket is on the board, down the right as on the trade board
  const right = o.perp ? 6 : 0;
  const widgets: Workspace["widgets"] = [{ id: uid(), kind: "plan", x: 0, y: 0, w: chart ? 7 : 12, h: 16, link: null, props: { planId: o.planId } }];
  if (chart) widgets.push({ id: uid(), kind: "chart", x: 7, y: 0, w: 17 - right, h: 16, link: "a" });
  if (o.perp) widgets.push({ id: uid(), kind: "order", x: 18, y: 0, w: 6, h: 25, link: "a" });
  let y = 16;
  const under: WidgetKind[] = [...(o.perp ? ["positions" as const] : []), ...(o.earn ? ["earn" as const] : []), ...(o.neutral ? ["funding" as const] : [])];
  const width = (24 - right) / 2;
  under.forEach((kind, i) => widgets.push({ id: uid(), kind, x: (i % 2) * width, y: y + Math.floor(i / 2) * 12, w: width, h: 12, link: kind === "positions" || kind === "earn" ? null : "a" }));
  y += Math.ceil(under.length / 2) * 12;
  if (chart) widgets.push({ id: uid(), kind: "talk", x: 0, y: Math.max(y, o.perp ? 25 : y), w: 12, h: 12, link: "a" });
  return { ...ws, template: "os-intent", links: { ...ws.links, a: chart ? o.asset : ws.links.a }, widgets };
}

/** The board a token opens on: the one on screen if it is a token board, else the first token board there is, else none (one is made). */
export function tokenBoardIn(boards: { id: string; template?: string | null }[], shown: string | null): string | null {
  const here = boards.find((b) => b.id === shown);
  if (here?.template === "os-token") return here.id;
  return boards.find((b) => b.template === "os-token")?.id ?? null;
}

/**
 * The places of the product as boards of the one screen. Home, Spot, Stocks and Portfolio were pages of another
 * site, each a window of its own; here each is a board the trader lands on, made of the same blocks as every
 * other board, and theirs to change from then on. One board a place is kept and reused (`placeBoardIn`).
 */
export type Place = "home" | "spot" | "stocks" | "portfolio" | "earn" | "predict" | "points" | "news" | "agent";
export type CoreDesk = "home" | "perps" | "predict" | "portfolio";
export const CORE_DESKS: readonly CoreDesk[] = ["home", "perps", "predict", "portfolio"] as const;

export function isCoreDesk(v: unknown): v is CoreDesk {
  return v === "home" || v === "perps" || v === "predict" || v === "portfolio";
}

export function coreDeskOfTemplate(template?: string | null): CoreDesk | null {
  if (template === "os-trade") return "perps";
  if (template === "os-home") return "home";
  if (template === "os-predict") return "predict";
  if (template === "os-portfolio") return "portfolio";
  return null;
}

export function buildCoreDesk(desk: CoreDesk): Workspace {
  return desk === "perps" ? tradeBoard() : placeBoard(desk);
}

const DEFAULT_AUTO_NAMES = new Set(["Trade", "Home", "Predict", "Portfolio", "Spot", "Stocks", "Earn", "News", "Points", "Token", "Agent"]);

/**
 * Splits legacy `os-boards` into the 4 persistent core desks (`Home`, `Perps`, `Predict`, `Portfolio`) and genuinely
 * user-created custom browser tabs. Auto-spawned duplicate place tabs from older sessions are pruned so the custom
 * tab bar to the right of `Home · Perps · Predict · Portfolio` starts clean unless the trader added/renamed boards.
 */
export function migrateLegacyBoards(saved: Workspace[], lastShownId?: string | null): {
  desks: Partial<Record<CoreDesk, Workspace>>;
  userTabs: Workspace[];
} {
  const desks: Partial<Record<CoreDesk, Workspace>> = {};
  const adoptedIds = new Set<string>();
  for (const d of CORE_DESKS) {
    const candidates = saved.filter((w) => coreDeskOfTemplate(w.template) === d);
    if (!candidates.length) continue;
    const preferred =
      (lastShownId ? candidates.find((w) => w.id === lastShownId) : undefined) ||
      candidates.reduce((best, cur) => ((cur.updatedAt || 0) >= (best.updatedAt || 0) ? cur : best));
    desks[d] = preferred;
    adoptedIds.add(preferred.id);
  }
  const seen = new Set<string>();
  const userTabs: Workspace[] = [];
  for (const w of saved) {
    if (adoptedIds.has(w.id) || seen.has(w.id) || w.template === "os-agent") continue;
    seen.add(w.id);
    const tpl = w.template || "";
    const isCustomTemplate = !tpl || tpl === "os-intent" || !tpl.startsWith("os-");
    const isRenamed = !DEFAULT_AUTO_NAMES.has(w.name.trim());
    if (isCustomTemplate || isRenamed) userTabs.push(w);
  }
  return { desks, userTabs };
}

/** Ensures a newly opened browser tab gets a distinct name ("Trade" -> "Trade 2" -> "Trade 3") when needed. */
export function uniqueTabName(name: string, taken: string[]): string {
  const base = name.trim() || "Untitled";
  const has = (n: string) => taken.some((t) => t.toLowerCase() === n.toLowerCase());
  if (!has(base)) return base;
  const stem = base.replace(/ \d+$/, "");
  for (let i = 2; ; i++) {
    const candidate = `${stem} ${i}`;
    if (!has(candidate)) return candidate;
  }
}
export const PLACES: Record<Place, { name: string; hint: string }> = {
  home: { name: "Home", hint: "Live perpetuals, 24h movers, market breadth, funding rates, and macro calendar." },
  spot: { name: "Spot", hint: "Explore all Solana tokens and memecoins in one view, with instant swap beside it." },
  stocks: { name: "Stocks", hint: "Buy tokenized shares and hold them in your wallet, around the clock." },
  portfolio: { name: "Portfolio", hint: "Unified exchange account: balances, open perpetuals, margin health, earn, and history." },
  agent: { name: "Agent", hint: "Study a chart with Scout, revisit research, and open your wallet agent." },
  earn: { name: "Earn", hint: "Lend what is idle or borrow against it." },
  news: { name: "News", hint: "The day's stories from every publisher, by subject; a market in a headline opens it." },
  predict: { name: "Predict", hint: "Polymarket and Kalshi events, bought in USDC from your wallet." },
  points: { name: "Points", hint: "What your trading has earned, your rank and your referral link." },
};
export function isPlace(v: unknown): v is Place { return typeof v === "string" && v !== "agent" && Object.prototype.hasOwnProperty.call(PLACES, v); }

export function placeBoard(place: Place): Workspace {
  const from = (id: string) => TEMPLATES.find((t) => t.id === id)!.build();
  const base = place === "stocks" ? from("stocks") : blank(PLACES[place].name);
  const widgets: Workspace["widgets"] = place === "home" ? [
    { id: uid(), kind: "markets", x: 0, y: 0, w: 24, h: 24, link: null },
    { id: uid(), kind: "funding", x: 0, y: 24, w: 12, h: 10, link: null },
    { id: uid(), kind: "releases", x: 12, y: 24, w: 12, h: 10, link: null },
  ] : place === "stocks" ? [
    // bought like a share: the company's chart, the share's ticket beside it, the list of companies with a share;
    // its news and earnings under the chart. No perp block (owner, 16 Nov).
    { id: uid(), kind: "chart", x: 0, y: 0, w: 12, h: 14, link: "a" },
    { id: uid(), kind: "order", x: 12, y: 0, w: 6, h: 14, link: "a" },
    { id: uid(), kind: "stocks", x: 18, y: 0, w: 6, h: 24, link: null },
    { id: uid(), kind: "news", x: 0, y: 14, w: 9, h: 10, link: "a" },
    { id: uid(), kind: "company", x: 9, y: 14, w: 9, h: 10, link: "a" },
  ] : place === "portfolio" ? [
    { id: uid(), kind: "summary", x: 0, y: 0, w: 24, h: 24, link: null },
    { id: uid(), kind: "positions", x: 0, y: 24, w: 16, h: 10, link: null },
    { id: uid(), kind: "alerts", x: 16, y: 24, w: 8, h: 10, link: "a" },
  ] : place === "earn" ? [
    { id: uid(), kind: "earn", x: 0, y: 0, w: 16, h: 22, link: null },
    { id: uid(), kind: "summary", x: 16, y: 0, w: 8, h: 22, link: null },
    { id: uid(), kind: "lpyields", x: 0, y: 22, w: 24, h: 20, link: null },
  ] : place === "news" ? [
    { id: uid(), kind: "newsfront", x: 0, y: 0, w: 17, h: 28, link: null },
    { id: uid(), kind: "releases", x: 17, y: 0, w: 7, h: 14, link: null },
    { id: uid(), kind: "movers", x: 17, y: 14, w: 7, h: 14, link: null },
  ] : place === "predict" ? [
    { id: uid(), kind: "predict", x: 0, y: 0, w: 24, h: 24, link: null },
    { id: uid(), kind: "news", x: 0, y: 24, w: 24, h: 8, link: "a" },
  ] : place === "points" ? [
    { id: uid(), kind: "points", x: 0, y: 0, w: 15, h: 22, link: null },
    { id: uid(), kind: "referral", x: 15, y: 0, w: 9, h: 22, link: null },
  ] : place === "agent" ? [
    // The agent with what it works on beside it: it drafts an order, the ticket that takes the draft is on the same
    // board; it speaks of a market, the chart is there; it watches positions, they are under the chart. On a phone
    // the agent is the block shown (the first in reading order), the others are the dock.
    { id: uid(), kind: "agent", x: 0, y: 0, w: 7, h: 26, link: "a" },
    { id: uid(), kind: "chart", x: 7, y: 0, w: 11, h: 14, link: "a" },
    { id: uid(), kind: "order", x: 18, y: 0, w: 6, h: 26, link: "a" },
    { id: uid(), kind: "positions", x: 7, y: 14, w: 11, h: 12, link: null },
  ] : place === "spot" ? [
    { id: uid(), kind: "tokens", x: 0, y: 0, w: 18, h: 24, link: null, props: { column: "all" } },
    { id: uid(), kind: "swap", x: 18, y: 0, w: 6, h: 14, link: null },
    { id: uid(), kind: "movers", x: 18, y: 14, w: 6, h: 10, link: null },
  ] : base.widgets;
  return { ...base, name: PLACES[place].name, template: "os-" + place, widgets };
}

/** The board of a place among the trader's boards, if they still have it. */
export function placeBoardIn(boards: { id: string; template?: string | null }[], place: Place): string | null {
  return boards.find((b) => b.template === "os-" + place)?.id ?? null;
}

/** A market named in the address (/os?market=nvda): a ticker and nothing else, or null. */
export function marketIn(raw: string | null | undefined): string | null {
  const s = (raw || "").trim().toUpperCase();
  return /^[A-Z0-9]{1,15}$/.test(s) ? s : null;
}

/**
 * A link to a market opens it on the board on screen: the blocks that follow group A move to it, the rest of the
 * board stays as the trader arranged it. A board with no such block cannot show a market (null): the caller opens
 * a Trade board on it instead, and the trader's board is left alone.
 */
export function withMarket(ws: Workspace, symbol: string, now = Date.now()): Workspace | null {
  if (!ws.widgets.some((w) => w.link === "a")) return null;
  return ws.links.a === symbol ? ws : { ...ws, links: { ...ws.links, a: symbol }, updatedAt: now };
}

export type TradingProduct = "perp" | "stock";
/** Keep the product, chart and first order ticket together. A pinned block keeps its market. */
export function acceptsInstrument(ws: Workspace, product: TradingProduct): boolean {
  const shares = /^(os-)?stocks$/.test(ws.template || "");
  if (shares !== (product === "stock") || ws.template === "os-token") return false;
  const chart = ws.widgets.find(w => w.kind === "chart"), order = ws.widgets.find(w => w.kind === "order");
  return chart?.link === "a" && order?.link === "a";
}
export function instrumentBoard(existing: Workspace[], product: TradingProduct, symbol: string): Workspace {
  const base = existing.find(ws => acceptsInstrument(ws, product)) || (product === "stock" ? placeBoard("stocks") : tradeBoard());
  return withMarket(base, symbol) || base;
}

/** "Trade" → "Trade copy" → "Trade copy 2": the first of these no board has. */
export function copyName(name: string, taken: string[]): string {
  const base = name.replace(/ copy( \d+)?$/, "") + " copy";
  const has = (n: string) => taken.some((t) => t.toLowerCase() === n.toLowerCase());
  if (!has(base)) return base;
  for (let i = 2; ; i++) if (!has(base + " " + i)) return base + " " + i;
}

/** A board's copy: its own id, its own block ids (a block's id is its key on the grid), a free name. */
export function duplicate(ws: Workspace, taken: string[], now = Date.now()): Workspace {
  return { ...ws, id: "ws-" + uid(), name: copyName(ws.name, taken), widgets: ws.widgets.map((w) => ({ ...w, id: uid(), props: w.props ? { ...w.props } : undefined })), links: { ...ws.links }, createdAt: now, updatedAt: now };
}

/** The board to show after `gone` is deleted: its neighbour to the right, else to the left, else none. */
export function afterDelete(ids: string[], gone: string): string | null {
  const i = ids.indexOf(gone);
  if (i < 0) return ids[0] ?? null;
  return ids[i + 1] ?? ids[i - 1] ?? null;
}

/** Does a board's blocks fit the grid: inside 24 columns, none over another? (A default that overlaps is drawn pushed apart, not as designed.) */
export function fits(ws: Workspace, cols = 24): boolean {
  const w = ws.widgets;
  if (w.some((a) => a.x < 0 || a.y < 0 || a.w < 1 || a.h < 1 || a.x + a.w > cols)) return false;
  for (let i = 0; i < w.length; i++) for (let j = i + 1; j < w.length; j++) {
    const a = w[i], b = w[j];
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return false;
  }
  return true;
}

/**
 * A board from a list of blocks: each at the size its kind asks for, set left to right, a new row when the grid's
 * 24 columns are used; the last block of a row is widened to the edge so no row ends in a hole. Blocks that follow
 * a market are put in group A (set to `symbol` when one is given).
 */
export function boardOf(name: string, kinds: WidgetKind[], symbol?: string, shape?: "trade", cols = 24): Workspace {
  const ws = blank(name);
  // "trade": the perp screen's own arrangement (chart, a narrow column, the ticket down the right, two under the chart)
  if (shape === "trade" && kinds.length === TRADE_SLOTS.length) {
    ws.widgets = kinds.map((kind, i) => ({ id: uid(), kind, ...TRADE_SLOTS[i], link: WIDGETS[kind].symbol ? ("a" as const) : null }));
    return symbol ? { ...ws, links: { ...ws.links, a: symbol } } : ws;
  }
  let x = 0, y = 0, rowH = 0, row: Workspace["widgets"] = [];
  const close = () => { if (row.length) { const last = row[row.length - 1]; last.w = cols - last.x; for (const w of row) w.h = rowH; } };
  for (const kind of kinds) {
    const spec = WIDGETS[kind];
    if (x + spec.w > cols) { close(); x = 0; y += rowH; rowH = 0; row = []; }
    const w = { id: uid(), kind, x, y, w: spec.w, h: spec.h, link: spec.symbol ? ("a" as const) : null };
    ws.widgets.push(w); row.push(w); x += spec.w; rowH = Math.max(rowH, spec.h);
  }
  close();
  return symbol ? { ...ws, links: { ...ws.links, a: symbol } } : ws;
}

/**
 * The block a change has just put on a board: the one widget the board has now and did not have before. A phone
 * shows one block at a time, so this is the block it must show next; without it a block added from the drawer
 * went on behind the one on screen and had to be found at the far end of the dock. Null when the change was
 * anything else (a move, a close, another board, several blocks at once such as a template).
 */
export function addedBlock(prev: Pick<Workspace, "id" | "widgets"> | null, next: Pick<Workspace, "id" | "widgets">): { id: string; kind: WidgetKind } | null {
  if (!prev || prev.id !== next.id || next.widgets.length !== prev.widgets.length + 1) return null;
  const had = new Set(prev.widgets.map((w) => w.id));
  const fresh = next.widgets.filter((w) => !had.has(w.id));
  return fresh.length === 1 ? { id: fresh[0].id, kind: fresh[0].kind } : null;
}
