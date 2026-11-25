// The personal agent, as it runs inside its wallet's sandbox (gVisor, no network, read-only root; see
// features/agent/model/sandbox.ts). It speaks only to the gateway, one JSON object per line on stdin and stdout.
// It holds no key and never learns the wallet's address: the model and every tool are the gateway's, bound there
// to the wallet the session signed for. What it owns is the turn's loop and its notes on this trader.
import readline from "node:readline";

const NOTES_MAX = 16 * 1024, LLM_MAX = 6, TOOL_MAX = 12;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const waiting = [];
rl.on("line", (line) => { const w = waiting.shift(); if (w) w(line); });
const next = () => new Promise((ok) => waiting.push(ok));
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
async function ask(o) { say(o); const line = await next(); const j = JSON.parse(line); if (j.op === "error") throw new Error(j.message || "gateway refused"); return j; }

/** notes: one fact per line, newest last; the oldest go first when they no longer fit */
function remember(notes, note) {
  const line = String(note || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!line) return notes;
  const lines = notes ? notes.split("\n").filter((l) => l && l !== line) : [];
  lines.push(line);
  while (lines.join("\n").length > NOTES_MAX && lines.length > 1) lines.shift();
  return lines.join("\n");
}
const forget = (notes, match) => { const m = String(match || "").toLowerCase().trim(); return m ? notes.split("\n").filter((l) => !l.toLowerCase().includes(m)).join("\n") : notes; };

async function turn(start) {
  let notes = typeof start.notes === "string" ? start.notes : "";
  const messages = [];
  for (const h of (start.history || []).slice(-8)) messages.push({ role: h.role === "you" ? "user" : "assistant", content: String(h.text).slice(0, 2000) });
  // the model must see a user turn first and turns alternating
  while (messages.length && messages[0].role !== "user") messages.shift();
  const memo = notes ? "What I keep about you:\n" + notes + "\n\n" : "";
  if (messages.length && messages[messages.length - 1].role === "user") messages.pop();
  messages.push({ role: "user", content: memo + String(start.text || "").slice(0, 2000) });
  let llm = 0, tools = 0, text = "";
  while (llm < LLM_MAX) {
    llm++;
    const r = await ask({ op: "llm", messages });
    const blocks = Array.isArray(r.content) ? r.content : [];
    text = blocks.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim() || text;
    const uses = blocks.filter((b) => b.type === "tool_use");
    if (!uses.length) break;
    messages.push({ role: "assistant", content: blocks });
    const results = [];
    for (const u of uses) {
      let content;
      if (u.name === "remember") { notes = remember(notes, u.input?.note); content = "Kept."; }
      else if (u.name === "forget") { notes = forget(notes, u.input?.match); content = "Dropped."; }
      else if (++tools > TOOL_MAX) content = "No more tool calls this turn; answer with what you have.";
      else { const t = await ask({ op: "tool", id: u.id, name: u.name, input: u.input || {} }); content = String(t.content ?? ""); }
      results.push({ type: "tool_result", tool_use_id: u.id, content: content.slice(0, 12000) });
    }
    messages.push({ role: "user", content: results });
  }
  say({ op: "done", text: text || "I could not finish that one. Ask again, or more narrowly.", notes });
}

const first = await next().catch(() => null);
let start = null;
try {
  start = first ? JSON.parse(first) : null;
  if (!start || start.op !== "start") throw new Error("no start");
  await turn(start);
} catch (e) {
  // a turn that fails keeps the notes it came with
  say({ op: "done", text: "Your agent stopped: " + String(e && e.message || e).slice(0, 120), notes: typeof start?.notes === "string" ? start.notes : "" });
}
process.exit(0);
