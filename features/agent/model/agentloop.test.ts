import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readLine } from "./sandbox.ts";

/** plays the gateway against the real in-sandbox program (run as a plain process here) */
function converse(start: object, reply: (m: Record<string, unknown>, n: number) => object | null): Promise<{ asked: Record<string, unknown>[]; done: Record<string, unknown> }> {
  return new Promise((ok, fail) => {
    const p = spawn(process.execPath, ["features/agent/sandbox/agent.mjs"], { stdio: ["pipe", "pipe", "inherit"] });
    const asked: Record<string, unknown>[] = []; let buf = "";
    p.stdout.on("data", (d) => {
      buf += d; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        const m = readLine(line) as Record<string, unknown>;
        if (m.error) return fail(new Error(String(m.error)));
        if (m.op === "done") { p.kill(); return ok({ asked, done: m }); }
        asked.push(m);
        const r = reply(m, asked.length);
        if (r) p.stdin.write(JSON.stringify(r) + "\n");
      }
    });
    p.stdin.write(JSON.stringify(start) + "\n");
  });
}

test("a turn: the model asks for a tool, the gateway answers, the agent keeps a note and answers", async () => {
  const { asked, done } = await converse({ op: "start", text: "watch SOL for me, I'm long from 140", history: [], notes: "likes short answers" }, (m, n) => {
    if (m.op === "llm" && n === 1) {
      const first = (m.messages as { content: string }[])[0].content;
      assert.match(first, /What I keep about you:\nlikes short answers/);
      return { op: "llm", content: [{ type: "tool_use", id: "t1", name: "get_book", input: { symbol: "SOL" } }, { type: "tool_use", id: "t2", name: "remember", input: { note: "long SOL from 140" } }] };
    }
    if (m.op === "tool") { assert.equal(m.name, "get_book"); return { op: "tool", id: m.id, content: '{"bid":141}' }; }
    return { op: "llm", content: [{ type: "text", text: "Watching SOL; bid 141." }] };
  });
  assert.deepEqual(asked.map((a) => a.op), ["llm", "tool", "llm"]);   // remember never reached the gateway
  assert.equal(done.text, "Watching SOL; bid 141.");
  assert.equal(done.notes, "likes short answers\nlong SOL from 140");
});

test("a gateway refusal ends the turn and keeps the notes it came with", async () => {
  const { done } = await converse({ op: "start", text: "hi", history: [], notes: "keep me" }, () => ({ op: "error", message: "The model did not answer." }));
  assert.match(String(done.text), /stopped: The model did not answer/);
  assert.equal(done.notes, "keep me");
});
