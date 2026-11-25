/**
 * The personal agent's sandbox, as rules a test can hold. One wallet, one sandbox: a gVisor (runsc) container on our
 * node with no network, a read-only root (node and its libraries, nothing else), a 16 MiB /tmp, and a cgroup that
 * stops it at 256 MiB with no swap, a quarter of a core and 64 tasks. It talks only through stdin and stdout, one
 * JSON object per line, to the gateway in the web worker, which holds every key and binds every tool to the wallet
 * the session signed for. The sandbox never learns which wallet it serves.
 * Measured on the node 2026-11-17: start ~350 ms; host files, DNS and loopback unreachable; over 256 MiB → killed.
 */

/** Plain Node is only an option on a developer or test process with no deployed service role. */
export function localAgentAllowed(environment: string | undefined, role: string | undefined) {
  return (environment === "development" || environment === "test") && (!role || role === "all");
}

/** the sandbox's name for a wallet: not the address (the sandbox's process list and logs never carry it) */
export async function sandboxName(wallet: string, salt: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ":" + wallet)));
  return "w" + [...d.slice(0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const LIMITS = {
  memoryBytes: 256 << 20,
  cpuQuota: 25_000, cpuPeriod: 100_000,
  pids: 64,
  /** one turn: the whole conversation with the gateway, model calls included */
  wallMs: 45_000,   // under the proxy's 60 s read timeout
  /** what the sandbox may say per line and per turn */
  lineBytes: 256 << 10, turnBytes: 1 << 20,
  /** model calls and tool calls per turn */
  llmCalls: 6, toolCalls: 12,
  /** what it may keep between turns */
  notesBytes: 16 << 10,
} as const;

/** The OCI runtime spec for one turn. Root is shared and read-only; the agent's code is bound read-only at /app. */
export function runSpec(o: { rootfs: string; app: string; cgroup: string }) {
  return {
    ociVersion: "1.0.2",
    process: {
      terminal: false, user: { uid: 65534, gid: 65534 }, cwd: "/tmp",
      args: ["/usr/bin/node", "--max-old-space-size=160", "--jitless", "/app/agent.mjs"],
      env: ["PATH=/usr/bin", "NODE_ENV=production", "HOME=/tmp"],
      capabilities: { bounding: [], effective: [], permitted: [] },
      rlimits: [{ type: "RLIMIT_NOFILE", hard: 256, soft: 256 }],
      noNewPrivileges: true,
      // the web service that starts it is the last thing the kernel may kill (OOMScoreAdjust=-900); a sandbox is not
      oomScoreAdj: 800,
    },
    root: { path: o.rootfs, readonly: true },
    hostname: "agent",
    mounts: [
      { destination: "/proc", type: "proc", source: "proc" },
      { destination: "/tmp", type: "tmpfs", source: "tmpfs", options: ["nosuid", "nodev", "noexec", "size=16m"] },
      { destination: "/app", type: "bind", source: o.app, options: ["rbind", "ro", "nosuid", "nodev"] },
    ],
    linux: {
      cgroupsPath: o.cgroup,
      namespaces: [{ type: "pid" }, { type: "ipc" }, { type: "uts" }, { type: "mount" }, { type: "network" }],
      // swap equal to the limit: no swap at all (the node has 64 GiB of it, which would let a sandbox grow quietly)
      resources: { memory: { limit: LIMITS.memoryBytes, swap: LIMITS.memoryBytes }, cpu: { quota: LIMITS.cpuQuota, period: LIMITS.cpuPeriod }, pids: { limit: LIMITS.pids } },
    },
  };
}

/** what the sandbox may ask of the gateway, checked line by line; anything else ends the turn */
export type FromSandbox =
  | { op: "llm"; messages: { role: "user" | "assistant"; content: unknown }[] }
  | { op: "tool"; id: string; name: string; input: Record<string, string | number> }
  | { op: "done"; text: string; notes: string };

export function readLine(line: string): FromSandbox | { error: string } {
  if (line.length > LIMITS.lineBytes) return { error: "line too long" };
  let j: unknown;
  try { j = JSON.parse(line); } catch { return { error: "not JSON" }; }
  if (!j || typeof j !== "object") return { error: "not an object" };
  const o = j as Record<string, unknown>;
  if (o.op === "llm") {
    if (!Array.isArray(o.messages) || o.messages.length < 1 || o.messages.length > 40) return { error: "bad messages" };
    for (const m of o.messages as Record<string, unknown>[]) if (!m || (m.role !== "user" && m.role !== "assistant") || m.content == null) return { error: "bad message" };
    return { op: "llm", messages: o.messages as { role: "user" | "assistant"; content: unknown }[] };
  }
  if (o.op === "tool") {
    if (typeof o.id !== "string" || !/^[\w-]{1,64}$/.test(o.id) || typeof o.name !== "string" || !/^[a-z_]{1,40}$/.test(o.name)) return { error: "bad tool call" };
    const input = o.input && typeof o.input === "object" && !Array.isArray(o.input) ? o.input as Record<string, unknown> : {};
    const clean: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(input).slice(0, 12)) {
      if (!/^\w{1,32}$/.test(k)) continue;
      if (typeof v === "number" && Number.isFinite(v)) clean[k] = v;
      else if (typeof v === "string") clean[k] = v.slice(0, 200);
    }
    return { op: "tool", id: o.id, name: o.name, input: clean };
  }
  if (o.op === "done") {
    if (typeof o.text !== "string" || typeof o.notes !== "string") return { error: "bad done" };
    if (new TextEncoder().encode(o.notes).length > LIMITS.notesBytes) return { error: "notes too long" };
    return { op: "done", text: o.text.slice(0, 4000), notes: o.notes };
  }
  return { error: "unknown op" };
}

/**
 * The tools the personal agent may call: Scout's reads, the wallet's own account and record (bound by the gateway
 * to the session's wallet, never to anything the sandbox says), and drafting an order that the trader signs.
 * Nothing that opens a tab or changes the screen: the agent works when no one is looking.
 */
export const AGENT_TOOLS = ["get_scout_decision", "get_market", "get_book", "get_movers", "get_news", "get_whales", "get_liquidations", "get_history", "get_options",
  "get_my_record", "test_stop_rule", "get_token_risk", "get_positions", "draft_order"] as const;
export const allowedTool = (name: string) => (AGENT_TOOLS as readonly string[]).includes(name);

/** Tools the sandbox answers itself, on its own notes: what it keeps about this trader between turns. */
export const LOCAL_TOOLS = [
  { name: "remember", description: "Keep a short note about this trader for later turns: a goal, a rule they set, a level they watch, a preference. One fact per call.", input_schema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] } },
  { name: "forget", description: "Drop the notes that contain this text, when the trader says something no longer holds.", input_schema: { type: "object", properties: { match: { type: "string" } }, required: ["match"] } },
] as const;

/** A day's budget per wallet: turns and model tokens. UTC day. */
export const BUDGET = { turns: 40, tokens: 120_000 } as const;
export interface Spent { day: string; turns: number; tokens: number }
export function spentToday(s: Spent | null, now: Date): Spent {
  const day = now.toISOString().slice(0, 10);
  return s && s.day === day ? s : { day, turns: 0, tokens: 0 };
}
export function canStart(s: Spent): string | null {
  if (s.turns >= BUDGET.turns) return "Your agent has done " + BUDGET.turns + " turns today. It starts again at 00:00 UTC.";
  if (s.tokens >= BUDGET.tokens) return "Your agent used today's reading budget. It starts again at 00:00 UTC.";
  return null;
}
