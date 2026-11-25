import { alphaRefuse } from "@/features/points/server/alphapass";
/**
 * Intent → plan. POST {text} (or {intent}) → {intent, words, missing, capped, best, others, refused, budgetUsd}.
 * The sentence is read by rule (features/intent/model/parse.ts); what the rules cannot read goes to Scout, whose
 * JSON is held to the same shape or dropped. Nothing is built or signed here: the plan's legs are built by
 * POST /api/swap/txi/build when the trader presses the button. Under /api/swap/tx* for the CDN and the worker.
 */
import { intentWords, parseIntent, validIntent, type Intent } from "@/features/intent/model/parse";
import { solve } from "@/features/intent/model/solve";
import { intentInputs } from "@/features/intent/server/inputs";
import { findToken, gateToken, type Found } from "@/features/intent/server/token";
import { spotImpact } from "@/features/intent/model/gate";
import { complete, modelConfig } from "@/features/scout/server/llm";
import { live } from "@/features/perps/server/live";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

const SHAPE = `Reply with one JSON object and nothing else, of this shape:
{"exposure":{"asset":"<a listed symbol, or USD for dollars>","side":"long"|"short"|"neutral","leverage":1-5},"budget":{"amount":<number>,"pay":"USDC"|"SOL"}|null,"limits":{"noLiquidation":true?,"maxLossPct":<number>?,"minYieldPct":<number>?,"horizon":"hour"|"day"|"week"|"open"?}}
If the message is not about a position the trader wants to hold, reply {}.`;

async function byScout(text: string, symbols: string[]): Promise<Intent | null> {
  if (!modelConfig()) return null;
  const said = await complete("You turn a trader's sentence into the position they want to hold, for a Solana trading terminal. Listed symbols: " + symbols.join(", ") + ".\n" + SHAPE, text, 200, 8000);
  const json = said?.match(/\{[\s\S]*\}/)?.[0];
  try { return json ? validIntent(JSON.parse(json), symbols) : null; } catch { return null; }
}

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  if (!allow("intent:" + clientIp(req), 1, 1, 6)) return Response.json({ error: "Please wait a moment." }, { status: 429, headers });
  const body = await req.json().catch(() => ({})) as { text?: unknown; intent?: unknown };
  const hub = live();
  await hub.ensureStats().catch(() => undefined);
  const symbols = hub.list().map((m) => m.symbol);
  let intent: Intent | null = null, missing: string[] = [], capped = false, from: "rules" | "scout" | "given" = "rules", ticker: string | null = null;
  if (body.intent) { intent = validIntent(body.intent, symbols); from = "given"; missing = intent && !intent.budget ? ["budget"] : []; }
  else {
    const text = String(body.text || "").slice(0, 300);
    const r = parseIntent(text, symbols);
    if (r) { ({ intent, missing, capped } = r); ticker = r.token || null; }
    else { intent = await byScout(text, symbols); from = "scout"; missing = intent && !intent.budget ? ["budget"] : []; }
  }
  if (!intent) return Response.json({ intent: null }, { headers });
  const inputs = await intentInputs();
  const budgetUsd = intent.budget ? (intent.budget.pay === "SOL" ? intent.budget.amount * (inputs.solUsd || 0) : intent.budget.amount) : 0;
  // a token by name: found, held to Scout's read, and priced by its pools; only ever bought, never levered
  let token: Found | null = null, held: string | null = null, said: string[] = [];
  if (ticker) {
    token = await findToken(ticker);
    if (!token) held = "No token called " + ticker + " trades on Solana right now.";
    else if (intent.exposure.side !== "long" || intent.exposure.leverage > 1) held = token.symbol + " is not a market with leverage or shorts here; it can only be bought.";
    else if (intent.budget) ({ held, said } = await gateToken(token, budgetUsd));
    if (token && !held) { inputs.spot = { ...inputs.spot, [ticker]: token.mint }; inputs.spotCost = { ...inputs.spotCost, [ticker]: inputs.swapCost + (spotImpact(budgetUsd, token.liquidityUsd) || 0) }; }
  }
  const solved = held ? { best: null, others: [], refused: held } : intent.budget ? solve(intent, inputs, budgetUsd) : { best: null, others: [], refused: null };
  if (solved.best && said.length) solved.best.notes.push(...said);
  return Response.json({ intent, words: intentWords(intent), from, missing, capped, budgetUsd, xsolId: inputs.xsol ? (inputs.xsol as { id?: string }).id ?? null : null,
    spot: token && !held ? { [ticker!]: token.mint } : {}, token: token ? { mint: token.mint, name: token.name } : null, ...solved }, { headers });
}
