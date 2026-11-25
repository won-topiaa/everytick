import { alphaRefuse } from "@/features/points/server/alphapass";
import { live } from "@/features/perps/server/live";
import { complete, modelConfig } from "@/features/scout/server/llm";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { WIDGETS, isBlock, type WidgetKind } from "@/features/workspace/model";
import { GOAL_BOARDS } from "@/features/os/model/ask";
import { REVIEW_SYSTEM, parseReview, possible, reviewPrompt, type Usage } from "@/features/os/model/review";
import type { BoardNow, Group } from "@/features/os/model/habits";
export const dynamic = "force-dynamic";

/**
 * Scout's review of how a trader uses the terminal (POST /api/agent/review). The trader's device sends counts and
 * the board's shape; the list of possible changes is made here, from this server's own markets and blocks, and
 * the model's answer is checked against it. Nothing is kept: no wallet address comes in and nothing is written.
 */
const SYMBOL = /^[A-Za-z0-9:._-]{1,15}$/;
const pairs = (v: unknown, max: number, key: (k: string) => boolean): [string, number][] =>
  Array.isArray(v) ? v.filter((x): x is [string, number] => Array.isArray(x) && typeof x[0] === "string" && key(x[0]) && typeof x[1] === "number" && x[1] > 0 && x[1] < 1e6).slice(0, max).map(([k, n]) => [k, Math.floor(n)]) : [];
const count = (v: unknown) => (typeof v === "number" && v > 0 && v < 1e6 ? Math.floor(v) : 0);

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  if (!allow("review:" + clientIp(req), 1, 0.05, 3)) return Response.json({ error: "rate limited" }, { status: 429 });
  const body = await req.json().catch(() => null) as { usage?: Record<string, unknown>; board?: Record<string, unknown>; lang?: string } | null;
  if (!body?.usage || !body.board) return Response.json({ error: "bad request" }, { status: 400 });
  const u = body.usage, b = body.board;
  const usage: Usage = {
    markets: pairs(u.markets, 8, (k) => SYMBOL.test(k)), blocks: pairs(u.blocks, 8, (k) => isBlock(k)), bars: pairs(u.bars, 4, (k) => /^\d{1,6}$/.test(k)),
    orders: count(u.orders), highLeverage: count(u.highLeverage), noStop: count(u.noStop), swaps: count(u.swaps), days: Math.min(14, count(u.days)),
  };
  const links = (b.links && typeof b.links === "object" ? b.links : {}) as Record<string, unknown>;
  const sym = (g: string) => (typeof links[g] === "string" && SYMBOL.test(links[g] as string) ? (links[g] as string) : "SOL");
  const board: BoardNow = {
    blocks: Array.isArray(b.blocks) ? b.blocks.filter((k): k is WidgetKind => isBlock(k)).slice(0, 40) : [],
    links: { a: sym("a"), b: sym("b"), c: sym("c"), d: sym("d") },
    chartSec: typeof b.chartSec === "number" && b.chartSec > 0 && b.chartSec <= 86400 ? b.chartSec : null,
    used: Array.isArray(b.used) ? b.used.filter((g): g is Group => g === "a" || g === "b" || g === "c" || g === "d") : [],
  };
  if (!modelConfig()) return Response.json({ by: null, proposals: [] }, { headers: { "cache-control": "no-store" } });
  const hub = live();
  await hub.ensureStats().catch(() => undefined);
  const listed = hub.list().map((m) => m.symbol);
  const catalogue = (Object.keys(WIDGETS) as WidgetKind[]).map((kind) => ({ kind, title: WIDGETS[kind].title }));
  const changes = possible(board, usage, listed, catalogue, GOAL_BOARDS);
  const text = await complete(REVIEW_SYSTEM, reviewPrompt(usage, board, changes, (k) => WIDGETS[k]?.title || String(k), (k) => WIDGETS[k]?.blurb || "", body.lang === "ko" ? "Korean" : "English"), 500, 18_000);
  const proposals = parseReview(text, changes).map((p) => ({ id: p.change.id, why: p.why }));
  return Response.json({ by: text ? "model" : null, model: text ? modelConfig()?.model || null : null, proposals }, { headers: { "cache-control": "no-store" } });
}
