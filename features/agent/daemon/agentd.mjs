#!/usr/bin/env node
// et-agentd: the only part of the personal agent that runs as root, because gVisor's runsc needs it. The web
// service runs unprivileged and asks for a turn over a unix socket (/run/et-agent/agentd.sock, group everytick):
// the first line it sends is {"id": "<sandbox name>-<6 hex>"}, then the turn's lines; the daemon pipes them into a
// fresh sandbox and the sandbox's lines back, and ends with {"op":"__exit","code":N}. The sandbox's spec is fixed
// here, never taken from the socket, so a compromised web service can start an agent but not a different container.
// Spec and limits: features/agent/model/sandbox.ts (kept equal by features/agent/model/agentd.test.ts).
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const SOCK_DIR = "/run/et-agent", SOCK = SOCK_DIR + "/agentd.sock";
const BASE = "/var/lib/et-agent", APP = "/opt/et-agent/app";
const RUNSC = ["/usr/bin/runsc", "/usr/local/bin/runsc"].find((p) => fs.existsSync(p));
const RELEASE = process.env.APP_ROOT || "/opt/everytick/current";
const MAX_LIVE = 12, WALL_MS = 50_000;
const ID = /^w[0-9a-f]{20}-[0-9a-f]{6}$/;
let live = 0;
/** the ids running now: a second turn under a live id would fail to start and its clean-up would delete the first */
const running = new Set();

export function spec(id) {
  return {
    ociVersion: "1.0.2",
    process: {
      terminal: false, user: { uid: 65534, gid: 65534 }, cwd: "/tmp",
      args: ["/usr/bin/node", "--max-old-space-size=160", "--jitless", "/app/agent.mjs"],
      env: ["PATH=/usr/bin", "NODE_ENV=production", "HOME=/tmp"],
      capabilities: { bounding: [], effective: [], permitted: [] },
      rlimits: [{ type: "RLIMIT_NOFILE", hard: 256, soft: 256 }],
      noNewPrivileges: true, oomScoreAdj: 800,
    },
    root: { path: path.join(BASE, "rootfs"), readonly: true },
    hostname: "agent",
    mounts: [
      { destination: "/proc", type: "proc", source: "proc" },
      { destination: "/tmp", type: "tmpfs", source: "tmpfs", options: ["nosuid", "nodev", "noexec", "size=16m"] },
      { destination: "/app", type: "bind", source: APP, options: ["rbind", "ro", "nosuid", "nodev"] },
    ],
    linux: {
      cgroupsPath: "/et-agent/" + id,
      namespaces: [{ type: "pid" }, { type: "ipc" }, { type: "uts" }, { type: "mount" }, { type: "network" }],
      resources: { memory: { limit: 268435456, swap: 268435456 }, cpu: { quota: 25000, period: 100000 }, pids: { limit: 64 } },
    },
  };
}

/** the agent's program is the live release's own */
function syncApp() {
  const want = fs.readFileSync(path.join(RELEASE, "features/agent/sandbox/agent.mjs"), "utf8");
  const at = path.join(APP, "agent.mjs");
  if (!fs.existsSync(at) || fs.readFileSync(at, "utf8") !== want) { fs.mkdirSync(APP, { recursive: true }); fs.writeFileSync(at, want, { mode: 0o644 }); }
}

function serve(sock) {
  let buf = "", child = null, done = false, id = null;
  const end = (code) => {
    if (done) return; done = true;
    clearTimeout(timer);
    try { sock.end(JSON.stringify({ op: "__exit", code }) + "\n"); } catch { /* gone */ }
    if (child) { child.kill("SIGKILL"); live--; }
    if (id) running.delete(id);
    if (id) spawn(RUNSC, ["--root=" + path.join(BASE, "state"), "delete", "--force", id], { stdio: "ignore" }).on("exit", () => fs.rmSync(path.join(BASE, "runs", id), { recursive: true, force: true }));
  };
  const timer = setTimeout(() => end(124), WALL_MS);
  sock.on("error", () => end(1));
  sock.on("close", () => end(1));
  sock.on("data", (d) => {
    if (child) { if (!done) child.stdin.write(d); return; }
    buf += d;
    const nl = buf.indexOf("\n");
    if (nl < 0) { if (buf.length > 256) end(2); return; }
    let first;
    try { first = JSON.parse(buf.slice(0, nl)); } catch { return end(2); }
    if (!first || typeof first.id !== "string" || !ID.test(first.id)) return end(2);
    if (live >= MAX_LIVE || !RUNSC) return end(75);
    if (running.has(first.id)) return end(2);
    id = first.id; running.add(id);
    try {
      syncApp();
      const dir = path.join(BASE, "runs", id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(spec(id)));
      child = spawn(RUNSC, ["--root=" + path.join(BASE, "state"), "--network=none", "--platform=systrap", "run", "--bundle", dir, id], { stdio: ["pipe", "pipe", "ignore"] });
      live++;
    } catch { return end(70); }
    // a write to a sandbox that has already gone, or a runsc that cannot start, is that turn's end, never the daemon's
    child.stdin.on("error", () => end(1));
    child.on("error", () => end(70));
    child.stdout.on("data", (out) => { if (!done) sock.write(out); });
    child.on("close", (code) => end(code ?? 1));
    const rest = buf.slice(nl + 1); buf = "";
    if (rest) child.stdin.write(rest);
  });
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  fs.mkdirSync(SOCK_DIR, { recursive: true });
  try { fs.unlinkSync(SOCK); } catch { /* none */ }
  const server = net.createServer(serve);
  server.listen(SOCK, () => {
    // root and the web service's group only
    const gid = Number(process.env.AGENTD_GID || 0);
    fs.chownSync(SOCK_DIR, 0, gid); fs.chmodSync(SOCK_DIR, 0o750);
    fs.chownSync(SOCK, 0, gid); fs.chmodSync(SOCK, 0o660);
    console.log("et-agentd listening; runsc " + (RUNSC ? "found" : "MISSING"));
  });
}
