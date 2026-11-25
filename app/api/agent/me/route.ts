import { readObjectBody } from "@/lib/server/request-body";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { sessionFrom } from "@/features/points/server/http";
import { allow } from "@/lib/server/ratelimit";
import { BUDGET, spentToday } from "@/features/agent/model/sandbox";
import { sandboxMode } from "@/features/agent/server/runner";
import { agentTurn } from "@/features/agent/server/gateway";
import { appendDecision, decisions, inbox, isProposal, markSeen, readNotes, readSpent, setWatch, watching, writeNotes } from "@/features/agent/server/store";
import { tally, verify } from "@/features/agent/model/declog";
export const dynamic = "force-dynamic";

/**
 * The signed-in wallet's own agent. GET: whether it runs here, what it keeps, what it spent today. POST {text,
 * history}: one turn in its sandbox. DELETE: forget everything it keeps. Every call is for the session's wallet only.
 */
const who = (req: Request) => sessionFrom(req);
const signIn = () => Response.json({ error: "Sign in with your wallet to use your agent." }, { status: 401 });

export async function GET(req: Request) {
  const wallet = who(req);
  if (!wallet) return signIn();
  // ?decisions=1: the wallet's decision log, checked (features/agent/model/declog.ts); the last hundred entries are sent
  if (new URL(req.url).searchParams.get("decisions") === "1") {
    const all = decisions(wallet);
    return Response.json({ chain: verify(all), tally: tally(all), entries: all.slice(-100), head: all.length ? all[all.length - 1].hash : null }, { headers: { "cache-control": "no-store" } });
  }
  const s = spentToday(readSpent(wallet), new Date());
  const items = inbox(wallet);
  if (new URL(req.url).searchParams.get("seen") === "1") markSeen(wallet);
  return Response.json({ runs: !!sandboxMode(), notes: readNotes(wallet), spent: { turns: s.turns, tokens: s.tokens }, budget: BUDGET, watching: watching(wallet), inbox: items }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const wallet = who(req);
  if (!wallet) return signIn();
  const input = await readObjectBody<{ text?: unknown; history?: unknown; watch?: unknown; outcome?: { of?: unknown; result?: unknown; sig?: unknown } }>(req, 64 * 1024);
  if (!input.ok) return Response.json({ error: "Invalid agent request." }, { status: input.status });
  const body = input.value;
  // what became of a proposal: signed (with the transaction) or dismissed. Not a turn; written to the wallet's log.
  if (body.outcome && typeof body.outcome === "object") {
    const of = String(body.outcome.of || ""), result = body.outcome.result === "signed" ? "signed" : body.outcome.result === "dismissed" ? "dismissed" : null;
    const sig = typeof body.outcome.sig === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(body.outcome.sig) ? body.outcome.sig : undefined;
    if (!result || !/^[0-9a-f]{64}$/.test(of) || !isProposal(wallet, of)) return Response.json({ error: "No such proposal." }, { status: 400 });
    if (!allow("agent-outcome:" + wallet, 1, 1, 10)) return Response.json({ error: "Too many at once." }, { status: 429 });
    const e = appendDecision(wallet, { kind: "outcome", at: Math.floor(Date.now() / 1000), of, result, ...(sig ? { sig } : {}) });
    return Response.json({ ok: true, hash: e.hash });
  }
  // turning the watch on or off is not a turn and costs nothing
  if (typeof body.watch === "boolean") { setWatch(wallet, body.watch); return Response.json({ watching: body.watch }); }
  if (!allow("agent-me:" + wallet, 1, 0.1, 3)) return Response.json({ error: "One message at a time. Try again in a moment." }, { status: 429 });
  const text = String(body.text || "").trim().slice(0, 1000);
  if (!text) return Response.json({ error: "Say what you want your agent to do." }, { status: 400 });
  const history = Array.isArray(body.history) ? (body.history as { role?: unknown; text?: unknown }[])
    .filter((h) => h && (h.role === "you" || h.role === "agent") && typeof h.text === "string").map((h) => ({ role: h.role as "you" | "agent", text: String(h.text).slice(0, 2000) })).slice(-8) : [];
  try {
    return Response.json(await agentTurn(wallet, text, history), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: String((e as Error).message || "Your agent did not answer.") }, { status: 503 });
  }
}

export async function DELETE(req: Request) {
  const wallet = who(req);
  if (!wallet) return signIn();
  writeNotes(wallet, "");
  return Response.json({ ok: true });
}
