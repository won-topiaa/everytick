#!/usr/bin/env node
/**
 * Release gate. Starts the freshly built server the way production runs it (web + worker) on spare ports
 * with a synthetic registry of N tokens, then throws a few hundred concurrent users at it and fails the
 * release if the trading path ever stalls.
 *
 *   node scripts/loadtest.mjs [--tokens 100000] [--users 300] [--streams 100] [--seconds 40]
 *
 * Pass criteria (web = trading path, worker = tokens):
 *   web    /api/ping probe every 100 ms: p99 < 250 ms; event loop never blocked > 1 s (measured in the server);
 *          requests p99 < 1500 ms; errors < 0.5 %
 *   worker /api/ping probe p99 < 600 ms; event loop never blocked > 3 s; requests p99 < 2500 ms; errors < 1 %
 * Exit code 0 = pass. Prints one JSON summary line at the end.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, createWriteStream, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const TOKENS = arg("tokens", 100_000), USERS = arg("users", 300), STREAMS = arg("streams", 100), SECONDS = arg("seconds", 40);
const WEB = arg("web-port", 3210), WORKER = arg("worker-port", 3211), RELAY = arg("relay-port", 8891);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const server = path.join(root, ".next", "standalone", "server.js");
if (!existsSync(server)) { console.error("build first: " + server + " missing"); process.exit(2); }

// ---------- synthetic registry ----------
const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const rnd = (n) => { let s = ""; for (let i = 0; i < n; i++) s += A[(Math.random() * 58) | 0]; return s; };
/** a real 32-byte address, so PDA derivations in the server do real work */
const key = () => { let n = 0n; for (let i = 0; i < 32; i++) n = (n << 8n) | BigInt((Math.random() * 256) | 0); let s = ""; while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; } return s; };
async function makeRegistry(dir) {
  const out = createWriteStream(path.join(dir, "tokens-registry.json"));
  const w = (s) => new Promise((r) => (out.write(s) ? r() : out.once("drain", r)));
  const now = Date.now();
  await w(`{"at":${now},"icons":[],"rows":[`);
  for (let i = 0; i < TOKENS; i++) {
    const age = Math.random() * 20 * 3600_000, grad = Math.random() < 0.03, pump = Math.random() < 0.8;
    const vol = Math.random() < 0.15 ? Math.random() * 50_000 : 0;
    const raw = {
      id: key(), name: "Load " + i, symbol: "L" + i, icon: Math.random() < 0.7 ? "https://ipfs.io/ipfs/Qm" + rnd(44) : undefined, decimals: 6, dev: key(),
      circSupply: 1e9, totalSupply: 1e9, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", launchpad: pump ? "pump.fun" : Math.random() < 0.5 ? "raydium-launchlab" : undefined,
      holderCount: (Math.random() * 500) | 0, liquidity: Math.random() * 30_000, mcap: Math.random() * 200_000, fdv: Math.random() * 200_000, usdPrice: Math.random() / 1e4,
      createdAt: new Date(now - age).toISOString(), ...(grad ? { graduatedAt: new Date(now - age / 2).toISOString(), graduatedPool: key() } : {}),
      stats5m: { priceChange: Math.random() * 20 - 10, buyVolume: vol / 50, sellVolume: vol / 60, numBuys: 5, numSells: 4, numTraders: 6, numNetBuyers: 1 },
      stats1h: { priceChange: Math.random() * 60 - 30, buyVolume: vol / 5, sellVolume: vol / 6, numBuys: 50, numSells: 40, numTraders: 60 },
      stats24h: { priceChange: Math.random() * 200 - 60, buyVolume: vol, sellVolume: vol * 0.9, numBuys: 500, numSells: 400, numTraders: 300 },
      audit: { mintAuthorityDisabled: true, freezeAuthorityDisabled: true, topHoldersPercentage: Math.random() * 60, devBalancePercentage: Math.random() * 10, devMigrations: 0 },
      organicScore: Math.random() * 100, organicScoreLabel: "medium", isVerified: false, tags: [],
    };
    await w((i ? "," : "") + JSON.stringify({ raw, curve: grad ? null : Math.random(), seenAt: now - age, refreshedAt: now - Math.random() * 3600_000, source: "geyser" }));
  }
  await w("]}");
  await new Promise((r) => out.end(r));
}

// ---------- servers ----------
const procs = [];
function start(role, port, data) {
  const env = { ...process.env, ET_ROLE: role, PORT: String(port), HOSTNAME: "127.0.0.1", DATA_DIR: data, POINTS_DB: path.join(data, "points.sqlite"), NEWS_CACHE: path.join(data, "news"),
    RELAY_PORT: String(RELAY), WEB_URL: "http://127.0.0.1:" + WEB, WORKER_URL: "http://127.0.0.1:" + WORKER, APP_ROOT: root, NODE_ENV: "production", POINTS_SYNC_MIN: "0",
    DATA_API_URL: process.env.DATA_API_URL || "https://perp-api.phoenix.trade", DATA_WS_URL: process.env.DATA_WS_URL || "wss://perp-api.phoenix.trade/v1/ws", MAKER_PORT: "8893" };
  // own process group: the web process spawns the order relay, and the whole tree must die with the test
  const p = spawn(process.execPath, [...(process.env.GATE_INSPECT === role ? ["--inspect=9229"] : []), server], { cwd: root, env, stdio: "ignore", detached: true });
  procs.push(p);
  return p;
}
const stopAll = () => { for (const p of procs) { try { process.kill(-p.pid, "SIGKILL"); } catch { try { p.kill("SIGKILL"); } catch { /* gone */ } } } };
process.on("exit", stopAll); process.on("SIGINT", () => process.exit(130));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp(port, secs) {
  for (let i = 0; i < secs * 2; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) }); if (r.ok) return true; } catch { /* starting */ } await sleep(500); }
  return false;
}

// ---------- load ----------
const WORKER_PATH = /^\/(api\/(tokens|swap|card|wallet|worker)|s\/)/;
const url = (p) => `http://127.0.0.1:${WORKER_PATH.test(p) ? WORKER : WEB}${p}`;
const MIX = [
  ["/api/live/markets", 5], ["/api/live/candles?symbol=SOL&interval=60", 3], ["/api/live/book?symbol=SOL", 3], ["/os", 5], ["/trade?market=SOL", 1], ["/home", 1], ["/api/whales", 1], ["/api/ping", 2],
  ["/api/tokens/pulse", 5], ["/api/tokens/trending", 1], ["/api/worker/health", 1],
];
const bag = MIX.flatMap(([p, w]) => Array(w).fill(p));
const stat = { web: { lat: [], err: 0, n: 0 }, worker: { lat: [], err: 0, n: 0 } };
const probe = { web: [], worker: [] };
const stalls = { web: [], worker: [] };
let loadStart = 0;
const pct = (a, q) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

async function user(id, until) {
  await sleep((id / USERS) * 4000); // ramp up over 4 s, the way people actually arrive
  const headers = { "x-forwarded-for": `10.${(id >> 8) & 255}.${id & 255}.${1 + (id % 250)}`, "accept-encoding": "gzip" };
  while (Date.now() < until) {
    const p = bag[(Math.random() * bag.length) | 0], side = WORKER_PATH.test(p) ? "worker" : "web";
    const t = performance.now();
    try {
      const r = await fetch(url(p), { headers, signal: AbortSignal.timeout(10_000) });
      await r.arrayBuffer();
      if (r.status >= 500) stat[side].err++;
    } catch { stat[side].err++; }
    stat[side].lat.push(performance.now() - t); stat[side].n++;
    await sleep(150 + Math.random() * 500);
  }
}
async function stream(id, until) {
  await sleep((id / Math.max(1, STREAMS)) * 4000);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), Math.max(0, until - Date.now()));
  try {
    const r = await fetch(url(`/api/live/stream?symbol=${["SOL", "BTC", "ETH"][id % 3]}&interval=60`), { headers: { "x-forwarded-for": `10.200.${id & 255}.9` }, signal: ctrl.signal });
    const reader = r.body.getReader();
    for (;;) { const { done } = await reader.read(); if (done) break; }
  } catch { /* aborted at the end */ }
}
const serverLag = { web: 0, worker: 0 };
async function prober(side, port, until) {
  while (Date.now() < until) {
    const t = performance.now();
    try { const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(8000) }); const j = await r.json(); serverLag[side] = Math.max(serverLag[side], j?.lag?.max || 0); const d = performance.now() - t; probe[side].push(d); if (d > 500) stalls[side].push({ at: +((Date.now() - loadStart) / 1000).toFixed(1), ms: Math.round(d) }); }
    catch { probe[side].push(8000); stalls[side].push({ at: +((Date.now() - loadStart) / 1000).toFixed(1), ms: 8000 }); }
    await sleep(100);
  }
}

const data = mkdtempSync(path.join(tmpdir(), "et-gate-"));
let code = 1;
try {
  const t0 = Date.now();
  await makeRegistry(data);
  console.error(`[gate] registry ${TOKENS} tokens in ${Date.now() - t0} ms`);
  start("web", WEB, data); start("worker", WORKER, data);
  if (!(await waitUp(WEB, 60)) || !(await waitUp(WORKER, 90))) throw new Error("servers did not start");
  // let the worker load the registry and the hub connect, the way a deploy warms up
  await fetch(url("/api/tokens/pulse")).then((r) => r.arrayBuffer()).catch(() => undefined);
  await sleep(8000);
  loadStart = Date.now();
  const until = Date.now() + SECONDS * 1000;
  console.error(`[gate] ${USERS} users + ${STREAMS} streams for ${SECONDS} s`);
  await Promise.all([
    ...Array.from({ length: USERS }, (_, i) => user(i, until)), ...Array.from({ length: STREAMS }, (_, i) => stream(i, until)),
    prober("web", WEB, until), prober("worker", WORKER, until),
  ]);
  const sum = (side) => ({ requests: stat[side].n, errorPct: +(100 * stat[side].err / Math.max(1, stat[side].n)).toFixed(2), p50: Math.round(pct(stat[side].lat, 0.5)), p99: Math.round(pct(stat[side].lat, 0.99)), max: Math.round(Math.max(0, ...stat[side].lat)),
    pingP99: Math.round(pct(probe[side], 0.99)), pingMax: Math.round(Math.max(0, ...probe[side])), loopLagMax: serverLag[side] });
  const web = sum("web"), worker = sum("worker");
  const fails = [];
  if (web.pingP99 > 250) fails.push("web ping p99 " + web.pingP99); if (web.loopLagMax > 1000) fails.push("web event loop blocked " + web.loopLagMax + " ms");
  if (web.p99 > 1500) fails.push("web p99 " + web.p99); if (web.errorPct > 0.5) fails.push("web errors " + web.errorPct + "%");
  if (worker.pingP99 > 600) fails.push("worker ping p99 " + worker.pingP99); if (worker.loopLagMax > 3000) fails.push("worker event loop blocked " + worker.loopLagMax + " ms");
  if (worker.p99 > 2500) fails.push("worker p99 " + worker.p99); if (worker.errorPct > 1) fails.push("worker errors " + worker.errorPct + "%");
  if (web.requests < USERS) fails.push("too few requests");
  console.log(JSON.stringify({ pass: !fails.length, fails, tokens: TOKENS, users: USERS, streams: STREAMS, seconds: SECONDS, web, worker, stalls: { web: stalls.web.slice(0, 12), worker: stalls.worker.slice(0, 12) } }));
  code = fails.length ? 1 : 0;
} catch (e) {
  console.log(JSON.stringify({ pass: false, fails: [String(e?.message || e)] }));
} finally {
  stopAll();
  try { rmSync(data, { recursive: true, force: true }); } catch { /* tmp */ }
}
process.exit(code);
