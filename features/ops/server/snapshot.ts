/**
 * One reading of every part of everytick on this host, for the ops engine (../model/checks.ts). Reads health
 * answers and the host's own counters only — no logs, no databases beyond the alpha mail counts.
 */
import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import tls from "node:tls";
import type { Snapshot } from "@/features/ops/model/checks";
import { merge, readLine, TOUCHES, type Change, type ChangeKind } from "@/features/ops/model/changes";
import { alphaMailState } from "@/features/points/server/alpha";
import { opsKeyHeader } from "@/lib/server/internal";

const get = async <T>(url: string, ms: number, headers?: Record<string, string>): Promise<T | null> => {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(ms), cache: "no-store", headers }); return (await r.json()) as T; } catch { return null; }
};

function memAvailGb(): number | null {
  try { const m = /MemAvailable:\s+(\d+)/.exec(fs.readFileSync("/proc/meminfo", "utf8")); return m ? Number(m[1]) / 1048576 : null; } catch { return null; }
}
/** the Solana node's resident memory, when it runs on this host */
function agaveRssGb(): number | null {
  try {
    for (const pid of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      let cmd = "";
      try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8"); } catch { continue; }
      if (!cmd.includes("agave-validator")) continue;
      const m = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"));
      return m ? Number(m[1]) / 1048576 : null;
    }
  } catch { /* not readable here */ }
  return null;
}
function diskFreePct(): number | null {
  for (const p of ["/mnt/solana", "/"]) {
    try { if (!fs.existsSync(p)) continue; const s = fs.statfsSync(p); return (s.bavail / s.blocks) * 100; } catch { /* next */ }
  }
  return null;
}
function release(): string | null {
  try { return path.basename(fs.realpathSync("/opt/everytick/current")); } catch { return null; }
}

const LEDGER = process.env.OPS_LEDGER || "/var/lib/everytick/changes.jsonl";
const REL = "/opt/everytick/releases";
/** the ledger's last lines: what was changed on this host, by deploys, by hand, and by the watchdog's repairs */
function ledger(): Change[] {
  try {
    const fd = fs.openSync(LEDGER, "r"), size = fs.fstatSync(fd).size, n = Math.min(size, 128 * 1024), buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n); fs.closeSync(fd);
    return buf.toString("utf8").split("\n").slice(size > n ? 1 : 0).map(readLine).filter((c): c is Change => !!c);
  } catch { return []; }
}
const mtime = (p: string, link = false) => { try { return (link ? fs.lstatSync(p) : fs.statSync(p)).mtimeMs; } catch { return null; } };
const newest = (dir: string, prefix: string) => { try { return fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).sort().pop() ?? null; } catch { return null; } };
/** what the files themselves say changed in the last week, for changes nobody wrote down */
function fileChanges(): Change[] {
  const out: Change[] = [], week = Date.now() - 7 * 86_400_000;
  const add = (at: number | null, kind: ChangeKind, what: string, undo?: string) => { if (at && at > week) out.push({ at, kind, what, undo, touches: TOUCHES[kind], from: "files" }); };
  add(mtime("/opt/everytick/current", true), "release", "release " + (release() || "?") + " went live", "/opt/everytick/bin/everytick-rollback");
  add(mtime("/opt/et-holders/et-holders"), "binary", "the holder index binary was replaced", fs.existsSync("/opt/et-holders/et-holders.prev") ? "cp /opt/et-holders/et-holders.prev /opt/et-holders/et-holders && systemctl restart et-holders" : undefined);
  for (const f of ["terminal", "shared", "maker", "watch"]) {
    const bak = newest("/etc/everytick", f + ".env.bak");
    add(mtime(`/etc/everytick/${f}.env`), "settings", `/etc/everytick/${f}.env was edited`, bak ? `cp /etc/everytick/${bak} /etc/everytick/${f}.env && systemctl restart everytick everytick-worker` : undefined);
  }
  const rb = newest("/home/sol", "start-rpc.sh.bak");
  add(mtime("/home/sol/start-rpc.sh"), "node", "the node's start flags (/home/sol/start-rpc.sh) were edited", rb ? `cp /home/sol/${rb} /home/sol/start-rpc.sh, then restart agave-rpc (owner's call)` : undefined);
  for (const site of ["/etc/nginx/sites-available/everytick-xyz", "/etc/nginx/conf.d/everytick-xyz.conf"]) add(mtime(site), "web-server", "the nginx site was changed", fs.existsSync(site + ".prev") ? `cp ${site}.prev ${site} && nginx -t && systemctl reload nginx` : undefined);
  for (const u of ["everytick", "everytick-worker", "everytick-maker", "et-holders"]) add(mtime(`/etc/systemd/system/${u}.service`), "service", `the ${u} service file was changed`);
  return out;
}
/** another release is kept to go back to */
function canRollback(): boolean {
  try { const cur = fs.realpathSync("/opt/everytick/current"); return fs.readdirSync(REL).some((d) => /^\d+$/.test(d) && path.join(REL, d) !== cur && fs.existsSync(path.join(REL, d, ".next"))); } catch { return false; }
}
/**
 * Days left on the origin's certificate. The services run as an unprivileged user, and Let's Encrypt keeps its live
 * directory to root: there the certificate is read the way a browser reads it, from this host's own nginx (SNI set,
 * the chain not judged, only its end date). Undefined: no certificate on this host.
 */
async function tlsDays(): Promise<number | null | undefined> {
  const domain = (process.env.SITE_URL || "https://everytick.xyz").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const f = `/etc/letsencrypt/live/${domain}/fullchain.pem`;
  try { return (Date.parse(new crypto.X509Certificate(fs.readFileSync(f)).validTo) - Date.now()) / 86_400_000; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT" && !fs.existsSync("/etc/letsencrypt/live")) return undefined; }
  return await new Promise<number | null>((done) => {
    const s = tls.connect({ host: "127.0.0.1", port: 443, servername: domain, rejectUnauthorized: false, timeout: 3000 }, () => {
      const to = s.getPeerCertificate()?.valid_to; s.end();
      done(to ? (Date.parse(to) - Date.now()) / 86_400_000 : null);
    });
    s.on("error", () => done(null)); s.on("timeout", () => { s.destroy(); done(null); });
  });
}

export async function snapshot(): Promise<Snapshot & { changes: Change[]; canRollback: boolean }> {
  const port = process.env.PORT || "3110";
  const site = (process.env.SITE_URL || "https://everytick.xyz").replace(/\/$/, "");
  const t = Date.now();
  const [web, holders, ping] = await Promise.all([
    get<Snapshot["web"] & { worker?: Snapshot["worker"] }>(`http://127.0.0.1:${port}/api/health`, 8000),
    get<Snapshot["holders"]>("http://127.0.0.1:8920/health", 2000),
    fetch(site + "/api/ping", { signal: AbortSignal.timeout(6000), cache: "no-store" }).then((r) => ({ ok: r.ok, ms: Date.now() - t })).catch(() => ({ ok: false, ms: Date.now() - t })),
  ]);
  // the information a trader reads: options, releases, whales, news — how fresh each is right now
  const wport = process.env.WORKER_PORT || "3111";
  const [opt, rel, wh, news] = await Promise.all([
    get<{ asof?: number; stale?: boolean }>(`http://127.0.0.1:${port}/api/options?symbol=BTC`, 8000),
    get<{ updated?: number; indicators?: { tier: number; next: number | null }[] }>(`http://127.0.0.1:${wport}/api/worker/releases`, 8000),
    get<{ updated?: number; tracked?: number }>(`http://127.0.0.1:${wport}/api/whales`, 5000),
    get<{ items?: { time?: number }[] }>(`http://127.0.0.1:${port}/api/live/news?symbol=BTC`, 5000),
  ]);
  const info: Snapshot["info"] = {
    optionsAgeS: opt?.asof ? (Date.now() - opt.asof) / 1000 : null,
    releasesRead: !!rel?.indicators, releasesUpcoming: rel?.indicators ? rel.indicators.filter((i) => i.tier === 1 && i.next && i.next * 1000 > Date.now()).length : null,
    releasesAgeS: rel?.updated ? (Date.now() - rel.updated) / 1000 : null,
    whalesAgeS: wh?.updated ? (Date.now() - wh.updated) / 1000 : null, whalesTracked: wh?.tracked ?? null,
    newsAgeS: news?.items?.length ? (Date.now() - Math.max(...news.items.map((i) => i.time || 0))) / 1000 : null,
  };
  const agave = agaveRssGb();
  const primary = agave != null || fs.existsSync("/etc/systemd/system/agave-rpc.service");
  // the maker runs on the primary only; the other origin is asked through the CDN's standby path
  const peerUrl = (process.env.PEER_URL ?? (primary ? site + "/__b" : "")).replace(/\/$/, "");
  const [maker, peer] = await Promise.all([
    primary || fs.existsSync("/etc/systemd/system/everytick-maker.service") ? get<{ ok?: boolean; live?: boolean }>("http://127.0.0.1:8793/health", 2000).then((m) => (m ? { ok: !!m.ok, live: !!m.live } : null)) : Promise.resolve(undefined),
    peerUrl ? get<{ ok?: boolean; markets?: number; checks?: Record<string, { ok: boolean; note?: string }> }>(`${peerUrl}/api/health?ops=${Date.now()}`, 8000, opsKeyHeader()).then((p) => (p ? { ok: !!p.ok, markets: p.markets, relay: p.checks?.relay?.ok, note: Object.entries(p.checks || {}).filter(([, v]) => !v.ok).map(([k, v]) => k + (v.note ? " (" + v.note + ")" : "")).join(", ") || undefined } : null)) : Promise.resolve(undefined),
  ]);
  const tlsLeft = await tlsDays();
  let alpha: Snapshot["alpha"] = null;
  try { alpha = alphaMailState(); } catch { alpha = null; }
  return {
    at: Date.now(),
    primary,
    release: release(),
    host: { memAvailGb: memAvailGb(), memTotalGb: os.totalmem() / 1073741824, diskFreePct: diskFreePct(), agaveRssGb: agave, load1: os.loadavg()[0], cores: os.cpus().length },
    // the live stream runs in the worker: its tape is the one that beats (the web process has none)
    web: web ? { ...web, worker: undefined, node: { ...web.node, tape: (web.worker as { tape?: unknown } | undefined)?.tape ?? web.node?.tape } } as Snapshot["web"] : null,
    worker: web?.worker ?? null,
    holders,
    publicPing: ping,
    alpha,
    info,
    maker, peer, tlsDays: tlsLeft,
    changes: merge(ledger(), fileChanges()),
    canRollback: canRollback(),
  };
}
