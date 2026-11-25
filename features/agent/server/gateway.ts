import {outlookIntent,outlookReply} from "@/features/scout/server/outlook";
/**
 * The personal agent's gateway: the only thing a wallet's sandbox can talk to. It knows which wallet a turn is for
 * (from the session the wallet signed, never from the sandbox), holds the model key, meters the day's budget,
 * answers tool calls with Scout's tools bound to that wallet, and keeps what the agent drafted for the trader to
 * sign. Spec: claude/personal-agent-per-wallet-sandbox-spec-2026-11-17.md.
 */
import { live } from "@/features/perps/server/live";
import { modelConfig, modelCoolingDown, modelRequest } from "@/features/scout/server/llm";
import { systemFor, languageLine } from "@/features/scout/model/harness";
import { runTool, TOOLS } from "@/features/scout/server/tools";
import { allowedTool, BUDGET, canStart, LIMITS, LOCAL_TOOLS, sandboxName, spentToday } from "@/features/agent/model/sandbox";
import { runTurn } from "@/features/agent/server/runner";
import { appendDecision, readNotes, readSpent, writeNotes, writeSpent } from "@/features/agent/server/store";
import { agentVersion, readOf, sha, type Read } from "@/features/agent/model/declog";
import type { OrderPlan } from "@/features/scout/model/pulse";

const busy = new Set<string>();

/** `decision`: the proposal's entry in the wallet's decision log, to be named when the trader signs or dismisses it */
export interface TurnOut { text: string; proposals: { text: string; plan: OrderPlan; decision?: string }[]; spent: { turns: number; tokens: number } }

export async function agentTurn(wallet: string, text: string, history: { role: "you" | "agent"; text: string }[]): Promise<TurnOut> {
  if (outlookIntent(text)) {
    const r=await outlookReply("",text);
    const spent=spentToday(readSpent(wallet),new Date());
    return {text:r.text,proposals:[],spent:{turns:spent.turns,tokens:spent.tokens}};
  }
  const cfg = modelConfig();
  if (!cfg || cfg.provider !== "anthropic") throw new Error("The agent's model is not set up on this server.");
  if (modelCoolingDown()) throw new Error("The personal agent’s conversation service is temporarily unavailable. Market tools are available in Scout.");
  const spent = spentToday(readSpent(wallet), new Date());
  const stop = canStart(spent);
  if (stop) throw new Error(stop);
  if (busy.has(wallet)) throw new Error("Your agent is still on the last message.");
  busy.add(wallet);
  try {
    const hub = live();
    await hub.ensureStats().catch(() => undefined);
    const markets = hub.list();
    const system = systemFor("ask", `You are this trader's personal agent on Everytick. You work for their wallet alone, inside a sandbox of your own; you see their account and record, nobody else's.
- Read with tools; every figure comes from a tool call in this turn.
- You may draft an order with draft_order. You never place one: the trader signs on the ticket. Say so when you draft.
- Keep what matters about this trader with remember (goals, rules they set, levels they watch, how they like answers); drop what no longer holds with forget. Your notes come at the top of their message.
- You cannot open tabs or change their screen; tell them where to look instead.
Markets: ${markets.map((m) => m.symbol).join(", ")}.${languageLine(text) ? "\n" + languageLine(text) : ""}`);
    const tools = [...TOOLS.filter((t) => allowedTool(t.name)).map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })), ...LOCAL_TOOLS];
    const proposals: TurnOut["proposals"] = [];
    // what this turn read, for the decision log: each tool call as made, and a hash of what it answered
    const read: Read[] = [];
    const agent = agentVersion(cfg.model, system, tools.map((t) => t.name));
    const ask = sha(text);
    // the sandbox's program counts its calls too, but the gateway is the side that holds the key: it counts for itself
    let tokens = 0, llmCalls = 0, toolCalls = 0;
    spent.turns += 1;
    writeSpent(wallet, spent);
    const name = await sandboxName(wallet, process.env.AGENT_NOTES_KEY || process.env.API_KEY_SECRET || "everytick");
    const out = await runTurn(name, { op: "start", text, history: history.slice(-8), notes: readNotes(wallet) }, async (m) => {
      if (m.op === "llm") {
        if (++llmCalls > LIMITS.llmCalls) throw new Error("No more model calls this turn.");
        if (spent.tokens + tokens >= BUDGET.tokens) throw new Error("Today's reading budget is used up.");
        const r = await modelRequest(cfg.root + "/v1/messages", {
          method: "POST", signal: AbortSignal.timeout(25_000),
          headers: { "x-api-key": cfg.key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: cfg.model, max_tokens: 1024, thinking: { type: "disabled" }, system, tools, messages: m.messages }),
        });
        if (!r.ok) throw new Error("The personal agent’s conversation service is temporarily unavailable.");
        const j = await r.json() as { content?: unknown[]; stop_reason?: string; usage?: { input_tokens?: number; output_tokens?: number } };
        tokens += (j.usage?.input_tokens || 0) + (j.usage?.output_tokens || 0);
        return { op: "llm", content: j.content || [], stop_reason: j.stop_reason };
      }
      // a tool call: only the agent's tools, and always for the session's wallet
      if (!allowedTool(m.name)) return { op: "tool", id: m.id, content: m.name + " is not one of your tools." };
      if (++toolCalls > LIMITS.toolCalls) return { op: "tool", id: m.id, content: "No more tool calls this turn; answer with what you have." };
      const r = await runTool(m.name, m.input, { focus: "SOL", text, markets, feeBps: null, authority: wallet });
      if ("content" in r) { read.push(readOf(m.name, m.input, r.content)); return { op: "tool", id: m.id, content: r.content }; }
      const done = r.done as { text?: string; plan?: OrderPlan };
      if (done.plan) {
        // written down before the trader sees it: a proposal that is not in the log was not made
        let decision: string | undefined;
        try { decision = appendDecision(wallet, { kind: "proposal", at: Math.floor(Date.now() / 1000), agent, ask, read: read.slice(-12), plan: done.plan as unknown as Record<string, unknown>, said: sha(String(done.text || "")) }).hash; } catch (e) { console.error("[agent] decision log: " + String((e as Error).message || e).slice(0, 120)); }
        proposals.push({ text: String(done.text || ""), plan: done.plan, decision }); return { op: "tool", id: m.id, content: String(done.text || "Drafted.") + " It is waiting for the trader to review and sign." }; }
      return { op: "tool", id: m.id, content: String(done.text || "Done.") };
    }).finally(() => { spent.tokens += tokens; writeSpent(wallet, spent); });
    writeNotes(wallet, out.notes);
    return { text: out.text, proposals, spent: { turns: spent.turns, tokens: spent.tokens } };
  } finally { busy.delete(wallet); }
}
