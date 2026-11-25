/**
 * Runs one turn of a wallet's agent in its sandbox and carries the conversation between it and the gateway.
 * On the node: gVisor (`runsc`, systrap platform, no network) with a fresh bundle per turn under /var/lib/et-agent,
 * the agent's code bound read-only from /opt/et-agent/app, a cgroup per turn. Measured: ~350 ms to start.
 * `AGENT_SANDBOX=process` runs the same program as a plain child process: for a developer's machine only, and
 * refused when the node is the host (the gateway reports the agent unavailable rather than run it unsandboxed).
 */
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { Duplex, PassThrough } from "node:stream";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { LIMITS, localAgentAllowed, readLine, runSpec, type FromSandbox } from "@/features/agent/model/sandbox";

const BASE = "/var/lib/et-agent", APP = "/opt/et-agent/app";
// the release's own copy of the agent's program: Next's standalone server moves its working directory into
// .next/standalone, so the release root is looked for there too
const SOURCE = [process.env.APP_ROOT || process.cwd(), process.cwd(), join(process.cwd(), "../.."), "/opt/everytick/current"].map((d) => join(d, "features/agent/sandbox/agent.mjs")).find((f) => existsSync(f)) || join(process.cwd(), "features/agent/sandbox/agent.mjs");
const RUNSC = ["/usr/bin/runsc", "/usr/local/bin/runsc"].find((p) => existsSync(p)) || null;
let live = 0;
const MAX_LIVE = 12;

// The web service runs unprivileged; runsc needs root, so the sandbox is started by et-agentd over this socket
// (features/agent/daemon/agentd.mjs), which holds the sandbox's spec fixed.
const AGENTD = process.env.AGENTD_SOCK || "/run/et-agent/agentd.sock";
export function sandboxMode(): "runsc" | "agentd" | "process" | null {
  if (process.env.AGENT_SANDBOX === "process" && localAgentAllowed(process.env.NODE_ENV, process.env.ET_ROLE)) {
    return existsSync(SOURCE) ? "process" : null;
  }
  if (existsSync(AGENTD)) return "agentd";
  return RUNSC && process.getuid?.() === 0 && existsSync(join(BASE, "rootfs/usr/bin/node")) ? "runsc" : null;
}

/** a turn through et-agentd, shaped like a child process: stdin, stdout, kill, and close with the sandbox's exit code */
function viaAgentd(id: string) {
  const sock = connect(AGENTD);
  const stdout = new PassThrough(), stderr = new PassThrough();
  const events = new Duplex({ read() {}, write(_c, _e, cb) { cb(); } });
  let buf = "", closed = false;
  // the close comes after the last line is read: "done" and "__exit" can arrive in one chunk, and a close said at once
  // would end the turn before the reader saw "done"
  const close = (code: number) => { if (closed) return; closed = true; stdout.once("end", () => events.emit("close", code)); stdout.end(); stdout.resume(); };
  sock.on("data", (d: Buffer) => {
    buf += d.toString("utf8");
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl + 1); buf = buf.slice(nl + 1);
      if (line.startsWith('{"op":"__exit"')) { try { close(Number(JSON.parse(line).code)); } catch { close(1); } return; }
      stdout.write(line);
    }
  });
  sock.on("error", () => events.emit("error", new Error("agentd")));
  sock.on("close", () => close(1));
  sock.write(JSON.stringify({ id }) + "\n");
  return {
    stdin: { write: (s: string) => sock.write(s), end: () => undefined },
    stdout, stderr,
    kill: () => sock.destroy(),
    on: (ev: string, f: (...a: any[]) => void) => { events.on(ev, f); }, // eslint-disable-line @typescript-eslint/no-explicit-any
  };
}

/** the agent's code on the node is the code of this release */
function syncApp() {
  const want = readFileSync(SOURCE, "utf8");
  const at = join(APP, "agent.mjs");
  if (!existsSync(at) || readFileSync(at, "utf8") !== want) { mkdirSync(APP, { recursive: true }); writeFileSync(at, want, { mode: 0o644 }); }
}

export type Reply = Record<string, unknown>;
/**
 * One turn. `start` is the first line the sandbox reads; `answer` is called for every request it makes and returns
 * what goes back. Resolves with the sandbox's last word, or throws with a reason a trader can read.
 */
export async function runTurn(name: string, start: Reply, answer: (m: Exclude<FromSandbox, { op: "done" }>) => Promise<Reply>): Promise<{ text: string; notes: string }> {
  const mode = sandboxMode();
  if (!mode) throw new Error("Agents are not running on this server yet.");
  if (live >= MAX_LIVE) throw new Error("Agents are busy right now. Try again in a few seconds.");
  live++;
  const id = name + "-" + randomBytes(3).toString("hex");
  const dir = join(BASE, "runs", id);
  // a child process, or a turn through et-agentd shaped like one
  type Proc = { stdin: { write: (s: string) => unknown; end: () => unknown }; stdout: NodeJS.ReadableStream; stderr: NodeJS.ReadableStream; kill: (sig?: NodeJS.Signals) => unknown; on: (ev: string, f: (...a: any[]) => void) => unknown }; // eslint-disable-line @typescript-eslint/no-explicit-any
  let child: Proc;
  try {
    if (mode === "agentd") {
      child = viaAgentd(id);
    } else if (mode === "runsc") {
      syncApp();
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "config.json"), JSON.stringify(runSpec({ rootfs: join(BASE, "rootfs"), app: APP, cgroup: "/et-agent/" + id })));
      child = spawn(RUNSC!, ["--root=" + join(BASE, "state"), "--network=none", "--platform=systrap", "run", "--bundle", dir, id], { stdio: ["pipe", "pipe", "pipe"] });
    } else {
      child = spawn(process.execPath, ["--max-old-space-size=160", SOURCE], { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin", NODE_ENV: "production" } });
    }
  } catch (e) { live--; throw e; }
  const proc = child;
  return await new Promise((resolve, reject) => {
    let said = 0, buf = "", over = false;
    const finish = (err: Error | null, out?: { text: string; notes: string }) => {
      if (over) return; over = true;
      clearTimeout(timer);
      try { proc.stdin.end(); } catch { /* gone */ }
      proc.kill("SIGKILL");
      if (mode === "runsc") {
        spawn(RUNSC!, ["--root=" + join(BASE, "state"), "delete", "--force", id], { stdio: "ignore" }).on("exit", () => rmSync(dir, { recursive: true, force: true }));
      }
      live--;
      if (err) reject(err); else resolve(out!);
    };
    const timer = setTimeout(() => finish(new Error("Your agent took too long and was stopped.")), LIMITS.wallMs);
    proc.on("error", () => finish(new Error("Your agent could not start.")));
    proc.on("close", (code) => finish(new Error(code === 137 ? "Your agent ran out of memory and was stopped." : "Your agent stopped before answering.")));
    proc.stderr.on("data", () => undefined);
    let chain = Promise.resolve();
    proc.stdout.on("data", (d: Buffer) => {
      said += d.length;
      if (said > LIMITS.turnBytes) return finish(new Error("Your agent said too much and was stopped."));
      buf += d.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const m = readLine(line);
        if ("error" in m) return finish(new Error("Your agent broke the rules of its sandbox (" + m.error + ") and was stopped."));
        if (m.op === "done") return finish(null, { text: m.text, notes: m.notes });
        // requests are answered in the order they came
        chain = chain.then(async () => {
          if (over) return;
          let reply: Reply;
          try { reply = await answer(m); } catch (e) { reply = { op: "error", message: String((e as Error).message || e).slice(0, 200) }; }
          if (!over) proc.stdin.write(JSON.stringify(reply) + "\n");
        });
      }
      if (buf.length > LIMITS.lineBytes) finish(new Error("Your agent broke the rules of its sandbox (line too long) and was stopped."));
    });
    proc.stdin.write(JSON.stringify(start) + "\n");
  });
}
