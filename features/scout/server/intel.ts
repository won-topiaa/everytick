import { publicResource } from "../../../lib/server/public-resource.ts";
/**
 * Token intel jobs: one background analysis per mint (launch wallets, deployer flow, linked clusters, what
 * the project's site and repository really are), cached in memory and on disk.
 *
 * Runs in the worker. A request never waits for a job: it gets the last report or "working" and polls.
 * Chain reads go to our own node first (free, fast); a node that prunes old blocks cannot see an old
 * token's launch, so those are read again from an endpoint that keeps history.
 */
import "server-only";
import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { PublicKey } from "@solana/web3.js";
import { analyze, classify, type Intel, type RepoFacts, type Rpc, type SiteFacts, type TokenFacts, type Verdict } from "@/features/scout/model/intel";
import { githubRef, siteFacts, websiteKind } from "@/features/asset/model/evidence";
import { redact, rpcUrls } from "../../../lib/server/rpc";
import { knownPools, tokenDetail, tokenKnown, type Token } from "../../spot/server/tokens";
import { HELIUS_TIP_ACCOUNTS, JITO_TIP_ACCOUNTS } from "../../perps/server/tips";
import { ROLE } from "../../../lib/server/role";

export interface IntelReport {
  mint: string;
  status: "ready" | "queued" | "working" | "failed";
  progress: number;            // 0..1 while working
  at: number | null;           // when the report was computed
  intel: Intel | null;
  verdict: Verdict | null;
  site: SiteFacts | null;
  repo: RepoFacts | null;
  ms?: number;
}
/** The two numbers a list row shows. */
export interface IntelBrief { kind: Verdict["kind"]; insidersPct: number | null; bad: number; at: number }

const DIR = path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "intel");
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PUBLIC = "https://api.mainnet.solana.com";
const isLocal = (u: string) => /\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(u);

// ---- chain access: per-endpoint pacing, 429 back-off, per-method refusals ----------------------------------
function endpoints(history: boolean): string[] {
  const own = (process.env.INTEL_RPC || "").split(",").map((x) => x.trim()).filter(Boolean);
  const list = [...new Set([...own, ...rpcUrls(), PUBLIC])];
  return history ? list.filter((u) => !isLocal(u)) : list;
}
const gapMs = (u: string) => (isLocal(u) ? 0 : u === PUBLIC ? 380 : 110);
const nextAt = new Map<string, number>();
const refused = new Set<string>();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function pace(url: string) {
  const gap = gapMs(url);
  if (!gap) return;
  const now = Date.now(), at = Math.max(now, nextAt.get(url) || 0);
  nextAt.set(url, at + gap);
  if (at > now) await sleep(at - now);
}
const cannotServe = (e: { code?: number; message?: string }) => e.code === -32010 || e.code === -32011 || /history is not available|excluded from account secondary indexes|unavailable for key|method not found/i.test(e.message || "");

class Budget extends Error {}
function makeRpc(history: boolean, budget: { calls: number; max: number; deadline: number }): Rpc {
  const urls = endpoints(history);
  return async <T,>(method: string, params: unknown[]): Promise<T> => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    let last = "no endpoint";
    for (const url of urls) {
      if (refused.has(method + " " + url)) continue;
      // the public endpoint meters heavy calls (blocks) by volume and needs real pauses; our own endpoints do not
      const tries = url === PUBLIC ? 5 : 3, wait = url === PUBLIC ? 2500 : 800;
      for (let attempt = 0; attempt < tries; attempt++) {
        if (++budget.calls > budget.max || Date.now() > budget.deadline) throw new Budget("budget");
        await pace(url);
        let res: Response;
        try { res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, cache: "no-store", signal: AbortSignal.timeout(12_000) }); }
        catch (e) { last = redact(String((e as Error).message)); break; }
        if (res.status === 429) { last = "429"; nextAt.set(url, Date.now() + wait * (attempt + 1)); continue; }
        if (!res.ok) { last = "HTTP " + res.status; break; }
        const j = await res.json().catch(() => null) as { result?: T; error?: { code?: number; message?: string } } | null;
        if (!j) { last = "bad json"; break; }
        if (j.error) {
          if (cannotServe(j.error)) { refused.add(method + " " + url); last = "refused"; break; }
          if (j.error.code === 429 || /too many requests|rate limit/i.test(j.error.message || "")) { last = "429"; nextAt.set(url, Date.now() + wait * (attempt + 1)); continue; }
          throw new Error(method + ": " + redact(String(j.error.message || j.error.code)).slice(0, 120));
        }
        return j.result as T;
      }
    }
    throw new Error(method + ": " + last);
  };
}
const onCurve = (a: string) => { try { return PublicKey.isOnCurve(new PublicKey(a).toBytes()); } catch { return true; } };

// ---- the project's own site: fetched without ever touching a private address --------------------------------
async function getPage(url: string) {
  const resource = await publicResource(url, { bytes: 700_000, timeout: 6000, accept: "text/html,application/xhtml+xml", prefix: true, httpsOnly: true });
  return resource && /html/i.test(resource.type) ? { url: resource.url, html: resource.bytes.toString("utf8") } : null;
}

// ---- GitHub: is the linked repository real, alive, and actually this token's? -------------------------------
const ghCache = new Map<string, { at: number; v: unknown }>();
async function gh<T>(pathname: string, raw = false): Promise<T | null> {
  const hit = ghCache.get(pathname);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.v as T | null;
  try {
    const r = await fetch("https://api.github.com" + pathname, { cache: "no-store", signal: AbortSignal.timeout(6000), headers: { accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json", "user-agent": "everytick", "x-github-api-version": "2022-11-28", ...(process.env.GITHUB_TOKEN ? { authorization: "Bearer " + process.env.GITHUB_TOKEN } : {}) } });
    if (r.status === 403 || r.status === 429) return null;                  // rate limited: unknown, not cached
    const v = r.ok ? (raw ? (await r.text()).slice(0, 300_000) : await r.json()) : null;
    ghCache.set(pathname, { at: Date.now(), v });
    if (ghCache.size > 4000) for (const k of [...ghCache.keys()].slice(0, 1000)) ghCache.delete(k);
    return v as T | null;
  } catch { return null; }
}
interface GhRepo { html_url: string; stargazers_count: number; forks_count: number; pushed_at: string | null; created_at: string | null; size: number; language: string | null; archived: boolean; fork: boolean; homepage: string | null; name: string; owner: { login: string } }
const hostOf = (u: string | null | undefined) => { try { return new URL(/^https?:/i.test(u || "") ? u! : "https://" + u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; } };
async function repoFacts(link: string, mint: string, siteHost: string | null): Promise<RepoFacts | null> {
  const ref = githubRef(link);
  if (!ref) return null;
  let repo: GhRepo | null = null;
  if (ref.repo) repo = await gh<GhRepo>(`/repos/${ref.owner}/${ref.repo}`);
  else {
    // a profile link: judge the account by its most starred original repository among the recently active ones
    const list = await gh<GhRepo[]>(`/users/${ref.owner}/repos?sort=pushed&per_page=20`);
    repo = (list || []).filter((r) => !r.fork).sort((a, b) => b.stargazers_count - a.stargazers_count)[0] || (list || [])[0] || null;
  }
  if (!repo) return null;
  const same = (h: string | null) => !!h && !!siteHost && (h === siteHost || h.endsWith("." + siteHost) || siteHost.endsWith("." + h));
  let linkedBy: RepoFacts["linkedBy"] = same(hostOf(repo.homepage)) ? "homepage" : null;
  if (!linkedBy) { const readme = await gh<string>(`/repos/${repo.owner.login}/${repo.name}/readme`, true); if (readme && readme.includes(mint)) linkedBy = "readme"; }
  if (!linkedBy && siteHost) { const owner = await gh<{ blog?: string | null }>(`/users/${repo.owner.login}`); if (same(hostOf(owner?.blog))) linkedBy = "owner"; }
  const t = (v: string | null) => (v ? Date.parse(v) || null : null);
  return { url: repo.html_url, stars: repo.stargazers_count || 0, forks: repo.forks_count || 0, pushedAt: t(repo.pushed_at), createdAt: t(repo.created_at), sizeKb: repo.size || 0, language: repo.language || null, archived: !!repo.archived, fork: !!repo.fork, linkedBy };
}

// ---- jobs ---------------------------------------------------------------------------------------------------
interface Job { mint: string; state: "queued" | "working"; progress: number; started: number; demand: boolean }
interface State { cache: Map<string, IntelReport>; jobs: Map<string, Job>; queue: string[]; running: number; failed: Map<string, number>; loaded: Set<string> }
const fresh: State = { cache: new Map(), jobs: new Map(), queue: [], running: 0, failed: new Map(), loaded: new Set() };
const S: State = (globalThis as unknown as { __etIntel?: State }).__etIntel ??= fresh;
const MAX_QUEUE = 60;
const maxRunning = () => (endpoints(false).some((u) => u !== PUBLIC) ? 2 : 1);

function ttl(r: IntelReport, t?: Token | null) {
  const age = t?.createdAt ? Date.now() - t.createdAt : Infinity;
  if (r.intel?.coverage !== "launch") return 30 * 60_000;
  return age < 6 * 3600_000 ? 10 * 60_000 : age < 3 * 86_400_000 ? 3600_000 : 12 * 3600_000;
}
const file = (mint: string) => path.join(DIR, mint + ".json");
async function load(mint: string): Promise<IntelReport | null> {
  if (S.loaded.has(mint)) return S.cache.get(mint) || null;
  S.loaded.add(mint);
  if (S.loaded.size > 50_000) S.loaded.clear();
  try { const r = JSON.parse(await readFile(file(mint), "utf8")) as IntelReport; if (r?.mint === mint && r.status === "ready") { S.cache.set(mint, r); return r; } } catch { /* nothing saved */ }
  return null;
}
async function save(r: IntelReport) {
  S.cache.delete(r.mint); S.cache.set(r.mint, r);
  if (S.cache.size > 1500) for (const k of [...S.cache.keys()].slice(0, 300)) S.cache.delete(k);
  try { await mkdir(DIR, { recursive: true }); await writeFile(file(r.mint) + ".tmp", JSON.stringify(r)); await rename(file(r.mint) + ".tmp", file(r.mint)); } catch { /* memory only */ }
}

function facts(t: Token): TokenFacts {
  return { symbol: t.symbol, name: t.name, launchpad: t.launchpad, createdAt: t.createdAt, verified: t.verified, devMints: t.devMints, devMigrations: t.devMigrations, holders: t.holders, top10Pct: t.top10_pct, socials: t.socials, websiteKind: websiteKind(t.socials.website) };
}
async function evidence(t: Token): Promise<{ site: SiteFacts | null; repo: RepoFacts | null }> {
  const kind = websiteKind(t.socials.website);
  let site: SiteFacts | null = null, link: string | null = kind === "github" ? t.socials.website! : null;
  if (kind === "site") {
    const page = await getPage(t.socials.website!.replace(/^http:/i, "https:"));
    site = page ? siteFacts(page.url, page.html, t.mint) : { url: t.socials.website!, ok: false, mentionsMint: false, title: null, description: null, github: null, docs: null, app: false, bytes: 0 };
    link = site.github;
  }
  const repo = link ? await repoFacts(link, t.mint, site?.mentionsMint ? hostOf(site.url) : null).catch(() => null) : null;
  return { site, repo };
}

async function run(mint: string, job: Job): Promise<IntelReport> {
  const t0 = Date.now();
  // The token's facts come from what the registry already holds. Jupiter allows ~60 requests a minute for the
  // whole server and the token feed lives on them: background analysis must never spend one (it did — one lookup
  // per analysed token starved the feed). Only an analysis a visitor asked for may look up a token we do not know.
  const t = tokenKnown(mint) ?? (job.demand ? await tokenDetail(mint).catch(() => null) : null);
  // without the token's own facts (deployer, creation time, links) there is nothing to classify: try again shortly
  if (!t) return { mint, status: "failed", progress: 0, at: Date.now(), intel: null, verdict: null, site: null, repo: null };
  const slow = endpoints(false).every((u) => u === PUBLIC);
  const opts = (onlyPublic: boolean) => ({
    dev: t?.dev || null, pools: knownPools(mint).concat(t?.graduatedPool ? [t.graduatedPool] : []), tipAccounts: new Set([...JITO_TIP_ACCOUNTS, ...HELIUS_TIP_ACCOUNTS]), isOnCurve: onCurve, readAccounts: true,
    createdAt: t?.createdAt ? Math.floor(t.createdAt / 1000) : null,
    ...(onlyPublic ? { maxHistoryPages: 2, blockWindow: 3, launchTxs: 60, maxWallets: 14, devTxs: 180, concurrency: 1 } : { maxHistoryPages: 6, blockWindow: 8, launchTxs: 150, maxWallets: 24, devTxs: 500, concurrency: 6 }),
    onPhase: (f: number) => { job.progress = Math.max(job.progress, f); },
    onProgress: (d: number, n: number) => { job.progress = Math.min(0.95, 0.45 + (0.5 * d) / Math.max(1, n)); },
  });
  const budget = { calls: 0, max: slow ? 600 : 2000, deadline: t0 + (slow ? 300_000 : 90_000) };
  job.progress = 0.05;
  const ev = t ? evidence(t).catch(() => ({ site: null, repo: null })) : Promise.resolve({ site: null, repo: null });
  let intel: Intel | null = null;
  try {
    intel = await analyze(makeRpc(false, budget), mint, opts(slow));
    // our node only keeps recent blocks: an older token's launch has to come from an endpoint with history
    if (intel.gap === "pruned" && endpoints(true).length) {
      const far = endpoints(true).every((u) => u === PUBLIC);
      const b2 = { calls: 0, max: far ? 600 : 2000, deadline: Date.now() + (far ? 300_000 : 90_000) };
      intel = await analyze(makeRpc(true, b2), mint, opts(far));
    }
  } catch (e) {
    if (!(e instanceof Budget)) console.error("[intel] " + mint.slice(0, 6) + " " + redact(String((e as Error).message)).slice(0, 160));
  }
  const { site, repo } = await ev;
  if (!intel && !t) return { mint, status: "failed", progress: 0, at: Date.now(), intel: null, verdict: null, site: null, repo: null };
  const verdict = t ? classify(facts(t), intel, site, repo) : null;
  return { mint, status: intel ? "ready" : "failed", progress: 1, at: Date.now(), intel, verdict, site, repo, ms: Date.now() - t0 };
}

function pump() {
  while (S.running < maxRunning() && S.queue.length) {
    const mint = S.queue.shift()!;
    const job = S.jobs.get(mint);
    if (!job) continue;
    job.state = "working"; job.started = Date.now();
    S.running++;
    void run(mint, job).then(async (r) => {
      if (r.status === "ready") { S.failed.delete(mint); await save(r); }
      else {
        S.failed.set(mint, Date.now());
        // a failed chain read still leaves the off-chain verdict worth showing — but never overwrite a good report with it
        if (r.verdict && !S.cache.get(mint)?.intel) S.cache.set(mint, { ...r, status: "failed" });
      }
    }).catch(() => { S.failed.set(mint, Date.now()); }).finally(() => { S.running--; S.jobs.delete(mint); pump(); });
  }
}
function enqueue(mint: string, front: boolean): Job | null {
  const cur = S.jobs.get(mint);
  if (cur) { if (front) { cur.demand = true; if (cur.state === "queued") S.queue = [mint, ...S.queue.filter((m) => m !== mint)]; } return cur; }
  if (Date.now() - (S.failed.get(mint) || 0) < 60_000) return null;
  if (S.queue.length >= MAX_QUEUE) { if (!front) return null; const dropped = S.queue.pop(); if (dropped) S.jobs.delete(dropped); }
  const job: Job = { mint, state: "queued", progress: 0, started: Date.now(), demand: front };
  S.jobs.set(mint, job);
  if (front) S.queue.unshift(mint); else S.queue.push(mint);
  pump();
  return job;
}

/** The report for a token page: the cached one (refreshed in the background when stale), or the job's progress. */
export async function intelReport(mint: string, mayStart: () => boolean = () => true): Promise<IntelReport> {
  if (!MINT_RE.test(mint)) throw new Error("bad mint");
  if (process.env.ET_SCOUT_ENABLED !== "1") return { mint, status: "failed", progress: 0, at: null, intel: null, verdict: null, site: null, repo: null };
  const hit = S.cache.get(mint) || (await load(mint));
  if (hit?.status === "ready") {
    if (ROLE !== "web" && Date.now() - (hit.at || 0) > ttl(hit)) enqueue(mint, false);
    return hit;
  }
  // the trading process never does bulk work: when it is standing in for the worker it only serves what is saved
  // `mayStart` is only asked when this request would begin a new analysis (the caller's per-visitor limit on new work)
  const job = ROLE === "web" ? null : S.jobs.get(mint) ? enqueue(mint, true) : mayStart() ? enqueue(mint, true) : null;
  if (job) return { mint, status: job.state, progress: job.progress, at: null, intel: null, verdict: hit?.verdict || null, site: hit?.site || null, repo: hit?.repo || null };
  return hit || { mint, status: "failed", progress: 0, at: null, intel: null, verdict: null, site: null, repo: null };
}
/** Cached report only — never starts work. */
export function intelPeek(mint: string): IntelReport | null {
  const r = S.cache.get(mint);
  return r?.status === "ready" ? r : null;
}
export function intelBrief(mint: string): IntelBrief | null {
  const r = intelPeek(mint);
  if (!r?.verdict) return null;
  return { kind: r.verdict.kind, insidersPct: r.intel?.coverage === "launch" ? r.intel.insiders.nowPct : null, bad: r.verdict.flags.filter((f) => f.level === "bad").length, at: r.at || 0 };
}
/** Analyse tokens people are about to look at (boards), behind any on-demand work. Skipped when only the public endpoint exists. */
// A report saved before a restart is read back from disk first: memory is empty after every deploy, and a brief that
// waits for a reader of the token page (intelReport) leaves lists built on briefs (Easy mode) empty until then.
export function intelPrewarm(mints: string[]) {
  if (process.env.ET_SCOUT_ENABLED !== "1" || ROLE === "web") return;
  const analyse = !endpoints(false).every((u) => u === PUBLIC);
  for (const m of mints) {
    if (S.cache.has(m) || S.jobs.has(m)) continue;
    if (!S.loaded.has(m)) { void load(m).then((r) => { if (!r && analyse && S.queue.length < MAX_QUEUE / 2) enqueue(m, false); }); continue; }
    if (!analyse || S.queue.length >= MAX_QUEUE / 2) return;
    enqueue(m, false);
  }
}
export function intelStats() { return { cached: S.cache.size, queued: S.queue.length, running: S.running, refused: refused.size }; }
