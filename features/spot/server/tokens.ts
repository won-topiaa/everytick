import { publicResource } from "../../../lib/server/public-resource.ts";
import { TokenNameIndex } from "../model/tokenindex";
import { createWriteStream } from "fs";
import { ROLE, WEB_URL } from "../../../lib/server/role";
import { shared } from "../../../lib/server/shared";
/**
 * Every token on Solana: launch feed, trending, search, detail and a risk score.
 *
 * Source today: Jupiter Tokens v2 (free, ~60 req/min) + pump.fun bonding-curve accounts read
 * straight from the chain for real graduation progress. When the Frankfurt node is live the
 * discovery side moves to Geyser (pump.fun / LaunchLab / DBC program streams) and the
 * holder/insider analysis to our own transaction history; the shapes below stay the same.
 */
import { PublicKey } from "@solana/web3.js";
import { mkdir, readFile, writeFile, rename } from "fs/promises";
import path from "path";
import { rpc } from "../../../lib/server/rpc";
import { onDiscovered, geyserStatus, mintStreamStats, type Discovered } from "./geyser";
import { prefetch as prefetchIcon } from "./icons";
import { localHolderSummary, spotfeedToken } from "./spotfeed";
import { tapeLastPrice } from "./tokentape";

const JUP = process.env.JUP_TOKENS_URL || JUP_HOST + "/tokens/v2";
import { parseMintMeta } from "@/features/spot/model/mintmeta";
import { BONK_PLATFORMS, canonicalPad, launchOrigin, padSplit, OTHER, STONK_PLATFORMS } from "../model/tokenpads.ts";
import { filterAndSortTokens, isBlueChip, isDefi, isLstOrStable, isMeme, type ExplorerTab, type SortDir, type SortKey } from "../model/explorer.ts";
import { isPhantomValuation } from "../model/tokenmetrics.ts";
import { addToStages, readStages, sortStages, stageLists, type StageLists } from "../model/pulselist.ts";
import { passesRisk, type RiskPass } from "../../workspace/tokencols.ts";
import { LAUNCHLAB, decodePool, onLaunchLab, poolOf, progress as launchProgress } from "../model/launchlab.ts";
import { jupAcquire, jupHeaders, jupSaw429, JUP_HOST, JUP_KEYED, JUP_LIMIT } from "./jupbudget";
import { isTwin, pickTwin, wantsTwin } from "../../markets/model/spottwin";
import { cap } from "@/lib/bounded";
const PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
// pump.fun curves start with virtual token reserves = 1.073 x total supply and sell 0.7931 x total before graduating.
// Curve configs vary in virtual SOL now, but these two ratios held on every curve we sampled.
const PUMP_VIRTUAL_START = 1.073, PUMP_SELLABLE = 0.7931;
const TRACK_HOURS = 24;
const MAX_TRACKED = Number(process.env.TOKENS_MAX_TRACKED || 120_000);

export type Stats = { priceChange?: number; buyVolume?: number; sellVolume?: number; numBuys?: number; numSells?: number; numTraders?: number; numNetBuyers?: number; buyOrganicVolume?: number; sellOrganicVolume?: number; numOrganicBuyers?: number };
export interface RawToken {
  id: string; name: string; symbol: string; icon?: string; decimals: number; dev?: string;
  twitter?: string; website?: string; telegram?: string; instagram?: string; otherUrl?: string;
  circSupply?: number; totalSupply?: number; tokenProgram?: string; launchpad?: string; metaLaunchpad?: string; partnerConfig?: string;
  graduatedPool?: string; graduatedAt?: string; holderCount?: number; fdv?: number; mcap?: number; usdPrice?: number;
  liquidity?: number; stats5m?: Stats; stats1h?: Stats; stats6h?: Stats; stats24h?: Stats;
  firstPool?: { id: string; createdAt: string }; mintAuthority?: string; freezeAuthority?: string;
  audit?: { mintAuthorityDisabled?: boolean; freezeAuthorityDisabled?: boolean; topHoldersPercentage?: number; devBalancePercentage?: number; devMigrations?: number; devMints?: number };
  organicScore?: number; organicScoreLabel?: "low" | "medium" | "high"; isVerified?: boolean; tags?: string[]; createdAt?: string; updatedAt?: string;
}

export interface RiskFlag { key: string; level: "bad" | "warn" | "good"; text: string }
export interface Token {
  mint: string; name: string; symbol: string; icon: string | null; decimals: number; dev: string | null;
  launchpad: string | null; program: "spl" | "token-2022";
  createdAt: number | null; graduatedAt: number | null; graduatedPool: string | null;
  price: number | null; mcap: number | null; fdv: number | null; liquidity: number | null; holders: number | null;
  change5m: number | null; change1h: number | null; change24h: number | null;
  buyUsd1h?: number | null; sellUsd1h?: number | null;
  vol5m: number; vol1h: number; vol24h: number; buys1h: number; sells1h: number; traders1h: number; netBuyers5m: number;
  organic: number | null; organicLabel: string | null; verified: boolean;
  dev_pct: number | null; top10_pct: number | null; devMints: number | null; devMigrations: number | null;
  mintRenounced: boolean | null; freezeRenounced: boolean | null;
  socials: { twitter?: string; website?: string; telegram?: string; instagram?: string };
  curve: number | null; // 0..1 bonding-curve progress for pump.fun tokens, null when graduated/unknown
  risk: number; // 0 (clean) .. 100 (run)
  flags: RiskFlag[];
  stage: "new" | "stretch" | "migrated" | "live";
  /** our own launch-wallet analysis, when it has already been run for this token (boards only) */
  intel?: { kind: "tech" | "project" | "meme"; insidersPct: number | null; bad: number; at: number };
}

function num(v: unknown): number | null { return typeof v === "number" && Number.isFinite(v) ? v : null; }
function ts(v?: string | null): number | null { if (!v) return null; const t = Date.parse(v); return Number.isFinite(t) ? t : null; }

export function scoreRisk(t: RawToken, curve: number | null): { risk: number; flags: RiskFlag[] } {
  const flags: RiskFlag[] = [];
  let risk = 0;
  const a = t.audit || {};
  const ageMin = t.createdAt ? (Date.now() - Date.parse(t.createdAt)) / 60_000 : null;
  if (a.mintAuthorityDisabled === false) { risk += 25; flags.push({ key: "mint", level: "bad", text: "Mint authority still active — supply can be inflated" }); }
  else if (a.mintAuthorityDisabled === true) flags.push({ key: "mint", level: "good", text: "Mint renounced" });
  if (a.freezeAuthorityDisabled === false) { risk += 20; flags.push({ key: "freeze", level: "bad", text: "Freeze authority active — wallets can be frozen" }); }
  else if (a.freezeAuthorityDisabled === true) flags.push({ key: "freeze", level: "good", text: "Freeze renounced" });
  const dev = num(a.devBalancePercentage);
  if (dev != null) {
    if (dev >= 20) { risk += 30; flags.push({ key: "dev", level: "bad", text: `Dev holds ${dev.toFixed(1)}% — one wallet can crash it` }); }
    else if (dev >= 10) { risk += 18; flags.push({ key: "dev", level: "bad", text: `Dev holds ${dev.toFixed(1)}%` }); }
    else if (dev >= 3) { risk += 8; flags.push({ key: "dev", level: "warn", text: `Dev holds ${dev.toFixed(1)}%` }); }
    else flags.push({ key: "dev", level: "good", text: dev < 0.01 ? "Dev sold out" : `Dev holds ${dev.toFixed(2)}%` });
  }
  const top = num(a.topHoldersPercentage);
  if (top != null) {
    if (top >= 50) { risk += 18; flags.push({ key: "top", level: "bad", text: `Top 10 hold ${top.toFixed(0)}%` }); }
    else if (top >= 30) { risk += 8; flags.push({ key: "top", level: "warn", text: `Top 10 hold ${top.toFixed(0)}%` }); }
    else flags.push({ key: "top", level: "good", text: `Top 10 hold ${top.toFixed(0)}%` });
  }
  const mints = num(a.devMints), migs = num(a.devMigrations);
  if (mints != null && mints >= 20) {
    const grad = migs != null && mints ? migs / mints : null;
    if (mints >= 100) { risk += 20; flags.push({ key: "serial", level: "bad", text: `Token factory: ${mints} launches${grad != null ? `, ${(grad * 100).toFixed(0)}% graduated` : ""}` }); }
    else if (grad != null && grad < 0.1) { risk += 12; flags.push({ key: "serial", level: "bad", text: `Serial deployer: ${mints} launches, ${(grad * 100).toFixed(0)}% graduated` }); }
    else { risk += 5; flags.push({ key: "serial", level: "warn", text: `Deployer launched ${mints} tokens before` }); }
  } else if (mints != null && mints <= 2) flags.push({ key: "serial", level: "good", text: mints <= 1 ? "First launch from this deployer" : "Deployer has 1 earlier launch" });
  const org = num(t.organicScore);
  if (org != null && (ageMin == null || ageMin > 20)) {
    if (org < 15) { risk += 10; flags.push({ key: "organic", level: "warn", text: "Volume looks bot-driven" }); }
    else if (org >= 60) { risk -= 8; flags.push({ key: "organic", level: "good", text: "Organic volume" }); }
  }
  const s1 = t.stats1h;
  if (s1 && (s1.numBuys || 0) + (s1.numSells || 0) > 50 && (s1.numTraders || 0) < 8) { risk += 10; flags.push({ key: "wash", level: "warn", text: `${(s1.numBuys || 0) + (s1.numSells || 0)} trades from ${s1.numTraders} wallets` }); }
  const liq = num(t.liquidity), mc = num(t.mcap);
  if (liq != null && mc != null && mc > 50_000 && liq / mc < 0.03) { risk += 8; flags.push({ key: "liq", level: "warn", text: `Thin liquidity: ${(liq / mc * 100).toFixed(1)}% of mcap` }); }
  if (!t.twitter && !t.website && !t.telegram) { risk += 5; flags.push({ key: "social", level: "warn", text: "No socials" }); }
  if (t.isVerified) { risk -= 10; flags.push({ key: "verified", level: "good", text: "Verified by Jupiter" }); }
  if (curve != null && curve > 0.9) flags.push({ key: "curve", level: "good", text: `Bonding curve ${(curve * 100).toFixed(0)}% — about to graduate` });
  return { risk: Math.max(0, Math.min(100, Math.round(risk))), flags };
}

/** original icon URL per mint; the client only ever sees /api/tokens/icon/<mint> */
const iconUrls = new Map<string, string>();
/** The registry already knows its tokens' icon URLs; the side map is only for tokens outside it (trending, search). */
export function iconUrlFor(mint: string) { return reg.get(mint)?.raw.icon || iconUrls.get(mint) || null; }
export function rememberIcon(mint: string, url: string | undefined | null) {
  // Never download here: shape() runs for every row of the registry. Icons are fetched when a browser asks
  // for one, and ahead of time only for the rows that make the boards (computePulse).
  if (!url || reg.has(mint)) return;
  if (iconUrls.size > 20_000) for (const k of [...iconUrls.keys()].slice(0, 5000)) iconUrls.delete(k);
  iconUrls.set(mint, url);
}

export function shape(t: RawToken, curve: number | null, now = Date.now()): Token {
  const created = ts(t.createdAt) ?? ts(t.firstPool?.createdAt);
  const graduatedAt = ts(t.graduatedAt);
  const { risk, flags } = scoreRisk(t, curve);
  const ageMin = created ? (now - created) / 60_000 : null;
  const launchpad = launchOrigin(t);
  let stage: Token["stage"] = "live";
  if (graduatedAt && now - graduatedAt < TRACK_HOURS * 3600_000) stage = "migrated";
  else if (!graduatedAt && launchpad && curve != null && curve >= 0.55 && curve < 0.999) stage = "stretch";
  else if (!graduatedAt && launchpad && curve == null && (t.mcap || 0) > 30_000 && ageMin != null && ageMin < TRACK_HOURS * 60) stage = "stretch";
  else if (!graduatedAt && curve != null && curve >= 0.999 && ageMin != null && ageMin < TRACK_HOURS * 60) stage = "migrated";
  else if (!graduatedAt && ageMin != null && ageMin < 180) stage = "new";
  else if (!graduatedAt && ageMin == null) stage = "new";
  const s5 = t.stats5m || {}, s1 = t.stats1h || {}, s24 = t.stats24h || {};
  const vol5m = (s5.buyVolume || 0) + (s5.sellVolume || 0);
  const vol1h = (s1.buyVolume || 0) + (s1.sellVolume || 0);
  const vol24h = (s24.buyVolume || 0) + (s24.sellVolume || 0);
  const rawPrice = num(t.usdPrice);
  const rawMcap = num(t.mcap) ?? num(t.fdv);
  const rawFdv = num(t.fdv);
  const liq = num(t.liquidity);
  const phantom = isPhantomValuation({ name: t.name, price: rawPrice, mcap: rawMcap, liquidity: liq, vol24h, curve });
  const finalRisk = phantom ? Math.max(75, risk) : risk;
  const finalFlags = phantom
    ? [{ key: "phantom", level: "bad" as const, text: "No active pool liquidity — dust trade valuation ignored" }, ...flags]
    : flags;
  return {
    mint: t.id, name: t.name || t.symbol || t.id.slice(0, 6), symbol: t.symbol || "?", icon: (rememberIcon(t.id, t.icon), t.icon ? "/api/tokens/icon/" + t.id : null), decimals: t.decimals ?? 6, dev: t.dev || null,
    launchpad, program: t.tokenProgram === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" ? "token-2022" : "spl",
    createdAt: created, graduatedAt, graduatedPool: t.graduatedPool || null,
    price: phantom ? null : rawPrice, mcap: phantom ? null : rawMcap, fdv: phantom ? null : rawFdv, liquidity: liq, holders: num(t.holderCount),
    change5m: phantom ? null : num(s5.priceChange), change1h: phantom ? null : num(s1.priceChange), change24h: phantom ? null : num(s24.priceChange),
    vol5m, vol1h, vol24h,
    buyUsd1h: num(s1.buyVolume), sellUsd1h: num(s1.sellVolume),
    buys1h: s1.numBuys || 0, sells1h: s1.numSells || 0, traders1h: s1.numTraders || 0, netBuyers5m: s5.numNetBuyers || 0,
    organic: num(t.organicScore), organicLabel: t.organicScoreLabel || null, verified: !!t.isVerified,
    dev_pct: num(t.audit?.devBalancePercentage), top10_pct: num(t.audit?.topHoldersPercentage), devMints: num(t.audit?.devMints), devMigrations: num(t.audit?.devMigrations),
    mintRenounced: t.audit?.mintAuthorityDisabled ?? null, freezeRenounced: t.audit?.freezeAuthorityDisabled ?? null,
    socials: { twitter: t.twitter, website: t.website, telegram: t.telegram, instagram: t.instagram },
    curve, risk: finalRisk, flags: finalFlags, stage,
  };
}

// ---- Jupiter fetch within the shared budget (see jupbudget.ts for what the host allows) ----
const LOOP_WAIT = 8000;   // indexing loops queue for a slot
const ASK_WAIT = 2500;    // a visitor's search or token page queues briefly, then says it is busy
// Without a key the host allows five calls per ten seconds for everything, so the loops run slower (about two
// calls per window together, and never more: see jupbudget) and the rest is for searches, token pages and quotes.
const SLOW = !JUP_KEYED;
// waitMs: how long a caller may queue for a slot. The indexing loops wait (a skipped round is a stale board);
// a visitor's search waits briefly; nothing waits by default.
async function jup<T>(path: string, timeoutMs = 8000, kind: "bg" | "ask" | "trade" | "discovery" = "bg", waitMs = 0): Promise<T> {
  if (!(await jupAcquire(kind, waitMs))) throw new Error("jup budget");
  const r = await fetch(JUP + path, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json", ...jupHeaders(JUP) } });
  if (r.status === 429) jupSaw429();
  if (!r.ok) throw new Error("jup " + r.status);
  const j = await r.json();
  if (!Array.isArray(j)) throw new Error("jup shape");
  return j as T;
}

// ---- pump.fun bonding curve progress straight from the chain ----
// Deriving a PDA costs ~0.3 ms of pure CPU (sha256 + curve checks): never derive the same one twice.
const pdaCache = new Map<string, string | null>();
function pumpCurvePda(mint: string): string | null {
  const hit = pdaCache.get(mint);
  if (hit !== undefined) return hit;
  if (pdaCache.size > 120_000) pdaCache.clear();
  const v = derivePumpCurvePda(mint);
  pdaCache.set(mint, v);
  return v;
}
const breathe = () => new Promise<void>((r) => setImmediate(r));
function derivePumpCurvePda(mint: string): string | null {
  try {
    return PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), new PublicKey(mint).toBuffer()], new PublicKey(PUMP_PROGRAM))[0].toBase58();
  } catch { return null; }
}
async function curveProgress(mints: string[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  const pdas: (readonly [string, string])[] = [];
  for (let i = 0; i < mints.length; i++) {
    const p = pumpCurvePda(mints[i]);
    if (p) pdas.push([mints[i], p]);
    if (i % 200 === 199) await breathe(); // let requests through while a big batch is derived
  }
  for (let i = 0; i < pdas.length; i += 100) {
    const batch = pdas.slice(i, i + 100);
    const infos = await rpc<{ value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [batch.map((b) => b[1]), { encoding: "base64", dataSlice: { offset: 8, length: 41 } }], 6000).catch(() => null);
    if (!infos) continue;
    infos.value.forEach((acc, k) => {
      const mint = batch[k][0];
      if (!acc) { out.set(mint, null); return; }
      const buf = Buffer.from(acc.data[0], "base64");
      if (buf.length < 41) { out.set(mint, null); return; }
      const virtualToken = Number(buf.readBigUInt64LE(0));
      const total = Number(buf.readBigUInt64LE(32)) || 1;
      const complete = buf[40] === 1;
      out.set(mint, complete ? 1 : Math.max(0, Math.min(1, (PUMP_VIRTUAL_START * total - virtualToken) / (PUMP_SELLABLE * total))));
    });
  }
  return out;
}

// ---- Metaplex metadata for brand-new mints (name/symbol/uri before any indexer has them) ----
const METAPLEX = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
async function readMetadata(mints: string[]): Promise<Map<string, { name: string; symbol: string; uri: string }>> {
  const out = new Map<string, { name: string; symbol: string; uri: string }>();
  const pdas = mints.map((m) => { try { return [m, PublicKey.findProgramAddressSync([Buffer.from("metadata"), new PublicKey(METAPLEX).toBuffer(), new PublicKey(m).toBuffer()], new PublicKey(METAPLEX))[0].toBase58()] as const; } catch { return null; } }).filter(Boolean) as (readonly [string, string])[];
  for (let i = 0; i < pdas.length; i += 100) {
    const batch = pdas.slice(i, i + 100);
    const infos = await rpc<{ value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [batch.map((b) => b[1]), { encoding: "base64", dataSlice: { offset: 65, length: 300 } }], 6000).catch(() => null);
    if (!infos) continue;
    infos.value.forEach((acc, k) => {
      if (!acc) return;
      const buf = Buffer.from(acc.data[0], "base64");
      try {
        let o = 0;
        const str = () => { const n = buf.readUInt32LE(o); o += 4; const v = buf.subarray(o, o + n).toString("utf8").replace(/\0+$/, ""); o += n; return v; };
        const name = str(), symbol = str(), uri = str();
        out.set(batch[k][0], { name, symbol, uri });
      } catch { /* short slice */ }
    });
  }
  return out;
}
/** The same three fields from a Token-2022 mint's own metadata extension, for mints that have no Metaplex account. */
async function readMintMetadata(mints: string[]): Promise<Map<string, { name: string; symbol: string; uri: string }>> {
  const out = new Map<string, { name: string; symbol: string; uri: string }>();
  for (let i = 0; i < mints.length; i += 100) {
    const batch = mints.slice(i, i + 100);
    const infos = await rpc<{ value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [batch, { encoding: "base64", commitment: "confirmed" }], 6000).catch(() => null);
    if (!infos) continue;
    infos.value.forEach((acc, k) => {
      if (!acc) return;
      const m = parseMintMeta(Buffer.from(acc.data[0], "base64"));
      if (m) out.set(batch[k], m);
    });
  }
  return out;
}
async function fetchIcon(uri: string): Promise<string | null> {
  if (!/^https?:/.test(uri)) return null;
  try {
    const resource = await publicResource(uri, { bytes: 256_000, timeout: 4000, accept: "application/json" });
    if (!resource) return null;
    const j = JSON.parse(resource.bytes.toString("utf8")) as { image?: string };
    return j.image ? j.image.replace("ipfs://", "https://ipfs.io/ipfs/") : null;
  } catch { return null; }
}

// ---- registry: everything seen in the last 24 h, refreshed in the background ----
interface Reg { raw: RawToken; launchPool?: string; curve: number | null; seenAt: number; refreshedAt: number; pending?: boolean; source?: "geyser" | "jup"; _s?: Token; _r?: number; _c?: number | null; _i?: string; _g?: string; _at?: number }
/**
 * Scoring a registry row is the expensive part of the pulse (25k rows). Keep each row's shaped form until
 * the row changes or ~30 s pass (ages and stages drift slowly); expiries are staggered so no second pays for all.
 */
const SHAPE_TTL = 30_000;
function shaped(r: Reg, now: number): Token {
  // cheap identity check (no string building): this runs for every row on every pulse
  if (r._s && r._r === r.refreshedAt && r._c === r.curve && r._i === r.raw.icon && r._g === r.raw.graduatedPool && now - (r._at || 0) < SHAPE_TTL) return r._s;
  r._s = shape(r.raw, r.curve, now);
  r._r = r.refreshedAt; r._c = r.curve; r._i = r.raw.icon; r._g = r.raw.graduatedPool;
  r._at = now - Math.random() * SHAPE_TTL * 0.5;
  return r._s;
}
const reg = new Map<string, Reg>();
const nameIndex = new TokenNameIndex();
function register(id: string, entry: Reg) {
  entry.raw.launchpad = launchOrigin(entry.raw, reg.get(id)?.raw.launchpad) ?? undefined;
  entry.launchPool ??= reg.get(id)?.launchPool ?? llPool.get(id);
  reg.set(id, entry);
  if (!entry.pending) nameIndex.set(entry.raw);
}
function forget(id: string) {
  reg.delete(id);
  nameIndex.delete(id);
}
let trending: RawToken[] = [];
let traded: RawToken[] = [];
let verified: RawToken[] = [];
let verifiedAt = 0;
let lastPulseError: string | null = null;
let lastRecentOk = Date.now();   // one late poll is not a broken feed: the board only reports a problem after a minute without news
let started = false;

async function pollRecent() {
  try {
    const rows = await jup<RawToken[]>("/recent", 8000, "discovery", JUP_LIMIT.windowMs + LOOP_WAIT);
    const now = Date.now();
    const fresh: string[] = [];
    for (const t of rows) {
      const cur = reg.get(t.id);
      if (!cur && (t.launchpad || "").startsWith("pump")) fresh.push(t.id);
      register(t.id, { raw: t, curve: cur?.curve ?? null, seenAt: cur?.seenAt ?? now, refreshedAt: now });
    }
    lastPulseError = null; lastRecentOk = now;
    if (fresh.length) for (const [mint, p] of await curveProgress(fresh)) { const cur = reg.get(mint); if (cur) cur.curve = p; }
  } catch (e) { lastPulseError = String((e as Error).message || e); }
}
async function refreshTracked() {
  const now = Date.now();
  for (const [k, v] of reg) if (now - v.seenAt > TRACK_HOURS * 3600_000) forget(k);
  // hard ceiling: on a mania day drop the oldest launches that never traded before anything else
  if (reg.size > MAX_TRACKED) {
    const dead = [...reg.values()].filter((r) => !r.raw.graduatedPool && !((r.raw.stats24h?.buyVolume || 0) + (r.raw.stats24h?.sellVolume || 0) > 100)).sort((a, b) => a.seenAt - b.seenAt);
    for (const r of dead.slice(0, reg.size - MAX_TRACKED)) forget(r.raw.id);
  }
  // oldest refreshed first, 100 per search call, at most 3 calls per cycle (1 on the keyless host)
  const ids = [...reg.values()].sort((a, b) => a.refreshedAt - b.refreshedAt).slice(0, SLOW ? 100 : 300).map((r) => r.raw.id);
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const rows = await jup<RawToken[]>("/search?query=" + batch.join(","), 8000, "bg", LOOP_WAIT).catch(() => null);
    if (!rows) break;
    for (const t of rows) { const cur = reg.get(t.id); if (cur) { cur.raw = { ...t, launchpad: launchOrigin(t, cur.raw.launchpad) ?? undefined, icon: t.icon || cur.raw.icon }; cur.refreshedAt = Date.now(); if (!cur.pending) nameIndex.set(cur.raw); } }
  }
  // Bonding-curve progress only moves on tokens that still trade: the young, the active and the nearly
  // graduated. (Refreshing every dead launch of the day was 30k PDA derivations + 300 RPC calls per cycle.)
  const alive = (r: Reg) => {
    const created = ts(r.raw.createdAt) || r.seenAt;
    const s1 = r.raw.stats1h;
    return now - created < 45 * 60_000 || ((s1?.buyVolume || 0) + (s1?.sellVolume || 0)) > 50 || (r.curve ?? 0) > 0.25;
  };
  const pump = [...reg.values()].filter((r) => (r.raw.launchpad || "").startsWith("pump") && !r.raw.graduatedPool && alive(r))
    .sort((a, b) => (b.curve ?? 0) - (a.curve ?? 0)).slice(0, 2500).map((r) => r.raw.id);
  const prog = await curveProgress(pump);
  for (const [mint, p] of prog) { const cur = reg.get(mint); if (cur) cur.curve = p; }
  // LaunchLab's curves (stonk.fun, letsbonk, LaunchLab itself): the same question, read from each launch's pool
  const ll = [...reg.values()].filter((r) => onLaunchLab(r.raw.launchpad, r.raw.metaLaunchpad) && !r.raw.graduatedPool && alive(r))
    .sort((a, b) => (b.curve ?? 0) - (a.curve ?? 0)).slice(0, 1500).map((r) => r.raw.id);
  for (const [mint, p] of await launchLabProgress(ll)) { const cur = reg.get(mint); if (cur) cur.curve = p; }
}

/**
 * Each LaunchLab launch's pool, by mint. Our node's launch stream reads it from the launch itself; for a launch
 * first seen through Jupiter the pool is the program address of the mint and its quote, and stonk.fun lets the
 * creator pick the quote, so the quotes seen so far are tried, most used first, then SOL, USDC and the tokenized
 * stocks we track. A mint with no pool found is tried again after ten minutes.
 */
const llPool = new Map<string, string>();
const llMissed = new Map<string, number>();
const llQuotes = new Map<string, number>([["So11111111111111111111111111111111111111112", 1], ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 1]]);
export function rememberLaunchPool(mint: string, pool: string) { llPool.set(mint, pool); cap(llPool, 50_000); const entry = reg.get(mint); if (entry) entry.launchPool = pool; }
async function findLaunchPools(mints: string[]) {
  const now = Date.now();
  const want = mints.filter((m) => !llPool.has(m) && !(now - (llMissed.get(m) || 0) < 600_000)).slice(0, 120);
  if (!want.length) return;
  const quotes = [...new Set([...[...llQuotes.entries()].sort((a, b) => b[1] - a[1]).map(([q]) => q), ...xMint.values(), ...xRaw.keys()])].slice(0, 90);
  for (const mint of want) {
    const pdas: [string, string][] = [];
    for (const q of quotes) { try { pdas.push([q, poolOf(mint, q)]); } catch { /* not a key */ } }
    const got = await rpc<{ value: ({ owner: string } | null)[] }>("getMultipleAccounts", [pdas.map((x) => x[1]), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }], 6000).catch(() => null);
    if (!got) return; // the node is busy: try the rest next cycle
    const i = got.value.findIndex((v) => v?.owner === "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj");
    if (i < 0) { llMissed.set(mint, Date.now()); cap(llMissed, 50_000); continue; }
    rememberLaunchPool(mint, pdas[i][1]);
    llQuotes.set(pdas[i][0], (llQuotes.get(pdas[i][0]) || 0) + 1); cap(llQuotes, 500);
    await breathe();
  }
}
async function launchLabProgress(mints: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!mints.length) return out;
  await findLaunchPools(mints);
  const known = mints.filter((m) => llPool.has(m));
  for (let i = 0; i < known.length; i += 100) {
    const batch = known.slice(i, i + 100);
    const res = await rpc<{ value: ({ owner: string; data: [string, string] } | null)[] }>("getMultipleAccounts", [batch.map((m) => llPool.get(m)), { encoding: "base64" }], 6000).catch(() => null);
    if (!res) continue;
    res.value.forEach((acc, k) => {
      const pool = acc?.owner === LAUNCHLAB ? decodePool(Buffer.from(acc.data[0], "base64")) : null;
      if (!pool || pool.base !== batch[k]) return;
      const entry = reg.get(batch[k]);
      if (entry) {
        const nextPad = STONK_PLATFORMS.has(pool.platform)
          ? "stonkfun"
          : BONK_PLATFORMS.has(pool.platform)
            ? "letsbonk.fun"
            : null;
        if (nextPad && entry.raw.launchpad !== nextPad) {
          entry.raw.launchpad = nextPad;
          entry._s = undefined;
        }
      }
      out.set(batch[k], launchProgress(pool));
      // every pool read teaches which quotes launches use, so the ones first seen through Jupiter are found sooner
      if (!llQuotes.has(pool.quote)) { llQuotes.set(pool.quote, 1); cap(llQuotes, 500); }
    });
  }
  return out;
}
async function pollTrending() {
  trending = await jup<RawToken[]>("/toptrending/1h", 8000, "bg", LOOP_WAIT).catch(() => trending);
  traded = await jup<RawToken[]>("/toptraded/24h", 8000, "bg", LOOP_WAIT).catch(() => traded);
  if (Date.now() - verifiedAt > 10 * 60_000) {
    const v = await jup<RawToken[]>("/tag?query=verified", 15000, "bg", LOOP_WAIT).catch(() => null);
    if (v) { verified = v.sort((a, b) => ((b.stats24h?.buyVolume || 0) + (b.stats24h?.sellVolume || 0)) - ((a.stats24h?.buyVolume || 0) + (a.stats24h?.sellVolume || 0))); verifiedAt = Date.now(); }
  }
  // launchpad tokens that are climbing or just graduated belong on the pulse board too
  const now = Date.now();
  for (const t of [...trending, ...traded]) {
    if (!launchOrigin(t) || reg.has(t.id)) continue;
    const created = ts(t.createdAt), grad = ts(t.graduatedAt);
    const recent = (created && now - created < TRACK_HOURS * 3600_000) || (grad && now - grad < TRACK_HOURS * 3600_000);
    if (recent) register(t.id, { raw: t, curve: null, seenAt: now, refreshedAt: now });
  }
}
function loop(fn: () => Promise<void>, everyMs: number, firstDelay = 0) {
  const tick = async () => { try { await fn(); } catch { /* keep looping */ } setTimeout(tick, everyMs); };
  setTimeout(tick, firstDelay);
}
const PENDING_MAX = 3000;
async function onLaunch(d: Discovered) {
  const cur = reg.get(d.mint);
  if (d.pool) rememberLaunchPool(d.mint, d.pool);
  if (cur) {
    if (d.launchpad && (!cur.raw.launchpad || cur.raw.launchpad === "raydium-launchlab" || cur.raw.launchpad === "met-dbc")) {
      cur.raw.launchpad = launchOrigin({ id: d.mint, launchpad: d.launchpad }, cur.raw.launchpad) ?? undefined;
      cur._s = undefined;
    }
    if (!cur.raw.dev && d.dev) cur.raw.dev = d.dev;
    return;
  }
  const now = Date.now();
  if (!d.launchpad) {
    // plain mint from the account stream: only worth tracking if it turns out to be tradable; cap the queue
    let pend = 0; for (const r of reg.values()) if (r.pending) pend += 1;
    if (pend >= PENDING_MAX) return;
  }
  register(d.mint, {
    raw: { id: d.mint, name: d.mint.slice(0, 4) + "…" + d.mint.slice(-4), symbol: "NEW", decimals: d.decimals ?? 6, dev: d.dev || undefined, launchpad: d.launchpad || undefined, createdAt: new Date(d.time).toISOString(), tokenProgram: undefined, holderCount: 1, organicScore: 0, audit: {}, totalSupply: d.supply },
    curve: d.launchpad === "pump.fun" ? 0 : null, seenAt: now, refreshedAt: 0, pending: true, source: "geyser",
  });
  if (!d.launchpad) return; // plain mints get metadata once Jupiter confirms a pool (fillPending/backfillIcons)
  // name/symbol/icon from Metaplex right away; Jupiter fills prices and audit a few seconds later
  try {
    const meta = (await readMetadata([d.mint])).get(d.mint);
    const cur = reg.get(d.mint);
    if (meta && cur) {
      cur.raw.name = meta.name || cur.raw.name; cur.raw.symbol = meta.symbol || cur.raw.symbol;
      const icon = await fetchIcon(meta.uri);
      cur.raw.icon = icon || meta.uri || undefined; // the icon cache can resolve a metadata JSON to its image itself
    }
  } catch { /* best effort */ }
}
const iconTried = new Set<string>();
/**
 * Tokens without an icon — which is every mint we heard of from the chain before any indexer did: read the name,
 * symbol and metadata URI off the chain (Metaplex account, or the Token-2022 mint itself) so a new pair has its
 * name within seconds, without spending a Jupiter call on it. Newest first: those are the ones on screen.
 */
async function backfillIcons() {
  const now = Date.now();
  const need = [...reg.values()].filter((r) => !r.raw.icon && !iconTried.has(r.raw.id)).sort((a, b) => b.seenAt - a.seenAt).slice(0, 100);
  if (!need.length) return;
  if (iconTried.size > 50_000) iconTried.clear();
  const ids = need.map((r) => r.raw.id);
  const metas = await readMetadata(ids);
  const rest = ids.filter((m) => !metas.has(m));
  if (rest.length) for (const [mint, m] of await readMintMetadata(rest)) metas.set(mint, m);
  for (const r of need) {
    const m = metas.get(r.raw.id);
    // a mint seen a moment ago may not be readable yet at this commitment: it gets a second look
    if (m || now - r.seenAt > 20_000) iconTried.add(r.raw.id);
    if (!m) continue;
    if (m.uri) r.raw.icon = m.uri;
    const stub = r.pending || !r.raw.symbol || r.raw.symbol === "NEW";
    if (stub && m.name) r.raw.name = m.name.slice(0, 64);
    if (stub && m.symbol) r.raw.symbol = m.symbol.slice(0, 24);
    if (stub && !r.pending) nameIndex.set(r.raw);
  }
}

/** brand-new mints: ask Jupiter every few seconds (4 with a key, 10 without) until it knows them, usually 2-10 s after creation */
async function fillPending() {
  const now = Date.now();
  const pendAll = [...reg.values()].filter((r) => r.pending && now - r.seenAt < 15 * 60_000).sort((a, b) => (a.raw.launchpad ? 0 : 1) - (b.raw.launchpad ? 0 : 1) || a.refreshedAt - b.refreshedAt);
  const pend = pendAll.slice(0, 100);
  if (!pend.length) return;
  for (const r of pend) r.refreshedAt = now;
  const rows = await jup<RawToken[]>("/search?query=" + pend.map((r) => r.raw.id).join(","), 8000, "bg", LOOP_WAIT).catch(() => null);
  if (!rows) return;
  for (const t of rows) {
    const cur = reg.get(t.id);
    if (!cur) continue;
    const icon = cur.raw.icon;
    cur.raw = { ...t, icon: t.icon || icon, launchpad: launchOrigin(t, cur.raw.launchpad) ?? undefined, createdAt: t.createdAt || cur.raw.createdAt };
    cur.refreshedAt = Date.now(); cur.pending = false; nameIndex.set(cur.raw);
  }
  const pump = pend.filter((r) => (r.raw.launchpad || "").startsWith("pump")).map((r) => r.raw.id);
  if (pump.length) for (const [mint, p] of await curveProgress(pump)) { const cur = reg.get(mint); if (cur && p != null) cur.curve = p; }
  for (const r of pendAll) if (r.pending && now - r.seenAt > (r.raw.launchpad ? 14 : 6) * 60_000) forget(r.raw.id); // never got a pool: not a token anyone can trade
}

// ---- persistence: survive deploys/restarts ----
const STORE = path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "tokens-registry.json");
async function save() {
  try {
    // serialise in slices with pauses: one JSON.stringify of the whole registry (60 MB+) froze the server for a second
    const all = [...reg.values()].filter((r) => !r.pending);
    await mkdir(path.dirname(STORE), { recursive: true });
    const out = createWriteStream(STORE + ".tmp");
    const write = (chunk: string) => new Promise<void>((res, rej) => out.write(chunk, (e) => (e ? rej(e) : res())));
    await write(`{"at":${Date.now()},"icons":${JSON.stringify([...iconUrls.entries()].slice(-5000))},"rows":[`);
    for (let i = 0; i < all.length; i += 400) {
      const part = all.slice(i, i + 400).map((r) => JSON.stringify({ raw: r.raw, launchPool: r.launchPool, curve: r.curve, seenAt: r.seenAt, refreshedAt: r.refreshedAt, source: r.source })).join(",");
      await write((i ? "," : "") + part);
      await breathe();
    }
    await write("]}");
    await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
    await rename(STORE + ".tmp", STORE);
  } catch (e) { console.error("[tokens] save " + String((e as Error).message)); }
}
async function load() {
  try {
    const j = JSON.parse(await readFile(STORE, "utf8")) as { rows: Reg[]; icons?: [string, string][] };
    const now = Date.now();
    for (const r of j.rows || []) if (now - r.seenAt < TRACK_HOURS * 3600_000 && !reg.has(r.raw.id)) register(r.raw.id, { ...r, pending: false });
    for (const [m, u] of j.icons || []) iconUrls.set(m, u);
    console.log("[tokens] restored " + reg.size + " tokens");
  } catch { /* first boot */ }
}

export function startTokens() {
  if (ROLE === "web") return; // the web process never indexes (see role.ts)
  if (started) return;
  started = true;
  shared("tokensStarted", () => true);
  void load().then(() => loop(save, 180_000, 120_000)); // the stringify of ~25k rows blocks for a moment: keep it rare
  loop(pollRecent, SLOW ? 20_000 : 12_000);
  loop(refreshTracked, 30_000, 4_000);
  // a list that is still empty (first rounds after a start, when every loop wants a slot) is asked for again soon
  { const again = async () => { try { await pollTrending(); } catch { /* next round */ } setTimeout(again, trending.length && traded.length && verified.length ? (SLOW ? 90_000 : 60_000) : 12_000); }; setTimeout(again, 1_500); }
  loop(fillPending, SLOW ? 10_000 : 4_000, 2_000);
  loop(backfillIcons, 2_000, 3_000);   // our own node, and only when there is a mint without a name: new pairs are named within a couple of seconds
  onDiscovered((d) => { void onLaunch(d); });
  void loadX().then(() => loop(refreshXStocks, SLOW ? 45_000 : 20_000, 5_000));
}

// ---- tokenized stocks: the spot side of the equity perps ----
// xStocks (issued by Backed) are real SPL tokens that track a share 1:1 and trade against SOL/USDC on
// Solana DEXes. For every equity perp we list, the matching token is looked up once — it must be verified by
// Jupiter and named "<Company> xStock"; a same-symbol copycat never qualifies — then only its price is refreshed.
const XSTORE = path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "xstocks.json");
const xMint = new Map<string, string>();          // perp symbol -> mint
const xRaw = new Map<string, RawToken>();         // mint -> latest token row
const xChecked = new Map<string, number>();       // perp symbol -> last lookup that found nothing
// crypto perps and the token each one is the perp of (features/markets/model/spottwin.ts has the rule)
const cMint = new Map<string, string>();          // perp symbol -> mint
const cChecked = new Map<string, number>();
let cSymbols: string[] = [];
let xSymbols: string[] = [];
let xSymbolsAt = 0;
const xMark = new Map<string, number>();          // perp symbol -> perp mark, to sanity-check the spot price
// A spot market is only offered when it can actually fill: enough pooled liquidity, and a price that agrees
// with the perp. A verified token with $800 in its pool and a price 99% off is not a market.
const X_MIN_LIQ = Number(process.env.XSTOCK_MIN_LIQUIDITY || 50_000);
const X_MAX_GAP = Number(process.env.XSTOCK_MAX_GAP || 0.1);
async function loadX() {
  try {
    const j = JSON.parse(await readFile(XSTORE, "utf8")) as { mints?: Record<string, string>; crypto?: Record<string, string> };
    for (const [k, v] of Object.entries(j.mints || {})) xMint.set(k, v);
    for (const [k, v] of Object.entries(j.crypto || {})) cMint.set(k, v);
  } catch { /* first boot */ }
}
const isXStock = (t: RawToken, symbol: string) => t.isVerified === true && /\bxStock$/i.test((t.name || "").trim()) && (t.symbol || "").toLowerCase() === (symbol + "x").toLowerCase();
async function refreshXStocks() {
  const now = Date.now();
  if (now - xSymbolsAt > 60_000 || !xSymbols.length) {
    try {
      const j = await fetch(WEB_URL + "/api/live/markets", { signal: AbortSignal.timeout(4000) }).then((r) => r.json()) as { markets?: { symbol: string; category: string; mark?: number | null; mid?: number | null }[] };
      const stocks = (j.markets || []).filter((m) => m.category === "Stocks");
      for (const m of stocks) { const px = m.mark ?? m.mid; if (px && px > 0) xMark.set(m.symbol, px); }
      const list = stocks.map((m) => m.symbol);
      if (list.length) { xSymbols = list; xSymbolsAt = now; }
      const crypto = (j.markets || []).filter((m) => m.category === "Crypto" && wantsTwin(m.symbol));
      for (const m of crypto) { const px = m.mark ?? m.mid; if (px && px > 0) xMark.set(m.symbol, px); }
      if (crypto.length) cSymbols = crypto.map((m) => m.symbol);
    } catch { /* web not up yet: next round */ }
  }
  // look up at most two unknown symbols per round: the Jupiter budget belongs to trades first
  let added = false;
  for (const sym of xSymbols.filter((x) => !xMint.has(x) && now - (xChecked.get(x) || 0) > 6 * 3600_000).slice(0, 3)) {
    try {
      const rows = await jup<RawToken[]>("/search?query=" + encodeURIComponent(sym + "x"), 8000, "bg", LOOP_WAIT);
      const hit = rows.filter((t) => isXStock(t, sym)).sort((a, b) => (b.liquidity || 0) - (a.liquidity || 0))[0];
      if (hit) { xMint.set(sym, hit.id); xRaw.set(hit.id, hit); added = true; } else xChecked.set(sym, now);
    } catch { break; }
  }
  // a crypto perp's token, by the twin rule; one lookup a round, after the shares, and a miss is asked again in six hours
  for (const sym of cSymbols.filter((x) => !cMint.has(x) && xMark.has(x) && now - (cChecked.get(x) || 0) > 6 * 3600_000).slice(0, 1)) {
    try {
      const hit = pickTwin(sym, xMark.get(sym), await jup<RawToken[]>("/search?query=" + encodeURIComponent(sym), 8000, "bg", LOOP_WAIT));
      if (hit) { cMint.set(sym, hit.id); xRaw.set(hit.id, hit); added = true; } else cChecked.set(sym, now);
    } catch { break; }
  }
  if (added) { try { await mkdir(path.dirname(XSTORE), { recursive: true }); await writeFile(XSTORE, JSON.stringify({ at: now, mints: Object.fromEntries(xMint), crypto: Object.fromEntries(cMint) })); } catch { /* next round */ } }
  // one request refreshes every known price
  const mints = [...new Set([...xMint.values(), ...cMint.values()])];
  for (let i = 0; i < mints.length; i += 100) {
    try { for (const t of await jup<RawToken[]>("/search?query=" + mints.slice(i, i + 100).join(","), 8000, "bg", LOOP_WAIT)) if (mints.includes(t.id)) xRaw.set(t.id, t); } catch { /* keep the last prices */ }
  }
}
/** Jupiter's whole list under one of its tags ("verified": a few thousand rows, ~5 MB), one budgeted background call. */
export async function jupTagged(tag: "verified" | "lst"): Promise<RawToken[]> {
  return await jup<RawToken[]>("/tag?query=" + tag, 60_000, "bg", LOOP_WAIT);
}
/** Jupiter's rows for up to 100 mints in one budgeted background call (the stock catalog's prices). */
export async function jupByMints(mints: string[]): Promise<RawToken[]> {
  const want = new Set(mints.slice(0, 100));
  if (!want.size) return [];
  return (await jup<RawToken[]>("/search?query=" + [...want].join(","), 8000, "bg", LOOP_WAIT)).filter((t) => want.has(t.id));
}

/** Perp symbol -> its tokenized stock, for every equity that has one; and `crypto`: perp symbol -> the token it is the perp of. */
export function xstocks(): { time: number; rows: Record<string, Token>; crypto: Record<string, Token> } {
  startTokens();
  const now = Date.now();
  const rows: Record<string, Token> = {};
  for (const [sym, mint] of xMint) {
    const raw = xRaw.get(mint);
    if (!raw || !raw.isVerified || !(raw.usdPrice && raw.usdPrice > 0) || (raw.liquidity || 0) < X_MIN_LIQ) continue;
    const mark = xMark.get(sym);
    if (mark && Math.abs(raw.usdPrice / mark - 1) > X_MAX_GAP) continue;
    rows[sym] = shape(raw, null, now);
  }
  // the twin rule is applied again on every answer: a token that has drifted from the mark or drained is not offered
  const crypto: Record<string, Token> = {};
  for (const [sym, mint] of cMint) { const raw = xRaw.get(mint); if (raw && isTwin(raw, sym, xMark.get(sym))) crypto[sym] = shape(raw, null, now); }
  return { time: now, rows, crypto };
}

function collectPulse() {
  startTokens();
  const now = Date.now();
  let tracked = 0, launched1h = 0, graduated1h = 0, clean = 0;
  const pads = new Map<string, number>(), groups = new Map<string, StageLists<Token>>();
  const all = stageLists<Token>();
  for (const r of reg.values()) {
    if (r.pending && !r.raw.launchpad) continue;
    const t = shaped(r, now);
    tracked++;
    if (t.createdAt && now - t.createdAt < 3600_000) launched1h++;
    if (t.graduatedAt && now - t.graduatedAt < 3600_000) graduated1h++;
    if (t.risk < 30 && t.symbol !== "NEW") clean++;
    const origin = t.launchpad || "dex";
    pads.set(origin, (pads.get(origin) || 0) + 1);
    let group = groups.get(origin);
    if (!group) { group = stageLists<Token>(); groups.set(origin, group); }
    addToStages(group, t, true);
    addToStages(all, t, false);
  }
  const counts = { tracked, pendingMints: reg.size - tracked, launched1h, launched24h: tracked, graduated1h, clean, byLaunchpad: Object.fromEntries(pads) };
  const info = { time: now, tracked, counts, error: lastPulseError && now - lastRecentOk > 60_000 ? lastPulseError : null, geyser: { ...geyserStatus(), ...mintStreamStats() } };
  return { info, groups, all, sorted: new Set<string>(), boards: new Map<string, StageLists<Token>>() };
}

let pulseSnapshot: ReturnType<typeof collectPulse> | undefined;
let refreshingPulse = false;
export function pulse(pad: string | null = null, risk: RiskPass = "all") {
  if (!pulseSnapshot) pulseSnapshot = collectPulse();
  else if (Date.now() - pulseSnapshot.info.time > 1000 && !refreshingPulse) {
    refreshingPulse = true;
    setImmediate(() => { try { pulseSnapshot = collectPulse(); } finally { refreshingPulse = false; } });
  }
  const { info, groups, all, sorted, boards } = pulseSnapshot;
  const filter = canonicalPad(pad);
  const originKey = filter ?? "";
  const key = JSON.stringify([filter, risk]);
  let rows = boards.get(key);
  if (!rows) {
    let candidates = filter ? groups.get(filter) : all;
    if (filter === OTHER && !candidates) {
      const named = new Set(padSplit(info.counts.byLaunchpad).filter(p => p.key !== OTHER).map(p => p.key));
      candidates = stageLists<Token>();
      for (const [origin, group] of groups) if (!named.has(origin)) {
        for (const token of group.listed) addToStages(candidates, token, true);
      }
      groups.set(OTHER, candidates);
    }
    if (candidates) {
      if (!sorted.has(originKey)) {
        sortStages(candidates);
        sorted.add(originKey);
      }
      rows = readStages(candidates, risk);
      boards.set(key, rows);
      for (const t of [...rows.fresh, ...rows.stretch, ...rows.migrated]) prefetchIcon(reg.get(t.mint)?.raw.icon);
    } else rows = stageLists<Token>();
  }
  return { ...info, filter, riskFilter: risk, ...rows };
}
export function trendingTokens(risk: RiskPass = "all") {
  startTokens();
  const now = Date.now();
  const page = (raw: RawToken[], limit: number) => {
    if (risk === "all") return raw.slice(0, limit).map(t => shape(t, null, now));
    const result: Token[] = [];
    for (const row of raw) {
      const token = shape(row, null, now);
      if (passesRisk(token.risk, risk)) result.push(token);
      if (result.length === limit) break;
    }
    return result;
  };
  return { time: now, ready: Boolean(trending.length || traded.length), riskFilter: risk, trending: page(trending, 40), traded: page(traded, 40), verified: page(verified, 120), verifiedTotal: verified.length };
}

// ---- Full paginated Solana catalog across ALL 100k+ indexed tokens + verified/trending/traded ----
interface CatalogSnap {
  at: number;
  all: Token[];
  byCat: Record<ExplorerTab, Token[]>;
  counts: Record<ExplorerTab, number>;
  byLaunchpad: Record<string, number>;
  namedPads: string[];
  launched1h: number;
  graduated1h: number;
  clean: number;
  sortedCache: Map<string, Token[]>;
}
let catalogSnap: CatalogSnap | null = null;
let refreshingCatalog = false;

function buildCatalogSnap(): CatalogSnap {
  const now = Date.now();
  const map = new Map<string, Token>();
  const trendingList: Token[] = [];
  const tradedList: Token[] = [];
  const verifiedList: Token[] = [];

  const put = (t: Token) => {
    const prev = map.get(t.mint);
    if (!prev) { map.set(t.mint, t); return t; }
    const merged: Token = {
      ...prev,
      price: prev.price ?? t.price,
      mcap: prev.mcap ?? t.mcap,
      liquidity: prev.liquidity ?? t.liquidity,
      holders: prev.holders ?? t.holders,
      vol24h: prev.vol24h || t.vol24h,
      vol1h: prev.vol1h || t.vol1h,
      vol5m: prev.vol5m || t.vol5m,
      change5m: prev.change5m ?? t.change5m,
      change1h: prev.change1h ?? t.change1h,
      change24h: prev.change24h ?? t.change24h,
      buyUsd1h: prev.buyUsd1h ?? t.buyUsd1h,
      sellUsd1h: prev.sellUsd1h ?? t.sellUsd1h,
      createdAt: prev.createdAt ?? t.createdAt,
      graduatedAt: prev.graduatedAt ?? t.graduatedAt,
      curve: prev.curve ?? t.curve,
      launchpad: prev.launchpad ?? t.launchpad,
      dev_pct: prev.dev_pct ?? t.dev_pct,
      top10_pct: prev.top10_pct ?? t.top10_pct,
      verified: prev.verified || t.verified,
    };
    map.set(t.mint, merged);
    return merged;
  };

  for (const r of trending) trendingList.push(put(shape(r, reg.get(r.id)?.curve ?? null, now)));
  for (const r of traded) tradedList.push(put(shape(r, reg.get(r.id)?.curve ?? null, now)));
  for (const r of verified) {
    const v24 = (r.stats24h?.buyVolume || 0) + (r.stats24h?.sellVolume || 0);
    if ((r.liquidity ?? 0) < 100 && v24 < 25) continue;
    verifiedList.push(put(shape(r, reg.get(r.id)?.curve ?? null, now)));
  }

  let launched1h = 0, graduated1h = 0, clean = 0;
  const pads = new Map<string, number>();
  for (const r of reg.values()) {
    if (r.pending) continue;
    const t = shaped(r, now);
    if (t.createdAt && now - t.createdAt < 3600_000) launched1h++;
    if (t.graduatedAt && now - t.graduatedAt < 3600_000) graduated1h++;
    if (t.risk < 30 && t.symbol !== "NEW") clean++;
    const origin = t.launchpad || "dex";
    pads.set(origin, (pads.get(origin) || 0) + 1);
    put(t);
  }

  const all = Array.from(map.values());
  const byCat: Record<ExplorerTab, Token[]> = {
    all,
    bluechip: [],
    trending: trendingList,
    traded: tradedList,
    defi: [],
    lst: [],
    memes: [],
    verified: verifiedList,
    migrated: [],
    stretch: [],
    fresh: [],
  };
  for (const t of all) {
    if (isBlueChip(t)) byCat.bluechip.push(t);
    if (isDefi(t)) byCat.defi.push(t);
    if (isLstOrStable(t)) byCat.lst.push(t);
    if (isMeme(t)) byCat.memes.push(t);
    if (t.stage === "migrated" || t.graduatedAt) byCat.migrated.push(t);
    if (t.stage === "stretch") byCat.stretch.push(t);
    if (t.stage === "new") byCat.fresh.push(t);
  }
  const byLaunchpad = Object.fromEntries(pads);
  const namedPads = padSplit(byLaunchpad).filter((p) => p.key !== OTHER).map((p) => p.key);
  const counts = {
    all: all.length,
    bluechip: byCat.bluechip.length,
    trending: byCat.trending.length,
    traded: byCat.traded.length,
    defi: byCat.defi.length,
    lst: byCat.lst.length,
    memes: byCat.memes.length,
    verified: byCat.verified.length,
    migrated: byCat.migrated.length,
    stretch: byCat.stretch.length,
    fresh: byCat.fresh.length,
  };
  return { at: now, all, byCat, counts, byLaunchpad, namedPads, launched1h, graduated1h, clean, sortedCache: new Map() };
}

export function catalogTokens(opts: {
  cat?: ExplorerTab;
  sort?: SortKey;
  dir?: SortDir;
  risk?: RiskPass;
  pad?: string | null;
  q?: string;
  offset?: number;
  limit?: number;
} = {}) {
  startTokens();
  if (!catalogSnap) catalogSnap = buildCatalogSnap();
  else if (Date.now() - catalogSnap.at > 10_000 && !refreshingCatalog) {
    refreshingCatalog = true;
    setImmediate(() => { try { catalogSnap = buildCatalogSnap(); } finally { refreshingCatalog = false; } });
  }
  const snap = catalogSnap;
  const cat: ExplorerTab = opts.cat && Object.hasOwn(snap.byCat, opts.cat) ? opts.cat : "all";
  const sortKey: SortKey = opts.sort || (cat === "trending" ? "default" : cat === "fresh" ? "age" : "vol24h");
  const sortDir: SortDir = opts.dir === "asc" ? "asc" : "desc";
  const risk: RiskPass = opts.risk || "all";
  const pad = canonicalPad(opts.pad);
  const q = (opts.q || "").trim();
  const limit = Math.max(20, Math.min(120, Math.floor(opts.limit || 80)));
  const offset = Math.max(0, Math.floor(opts.offset || 0));
  const allowUnlisted = cat === "fresh" || cat === "stretch" || cat === "migrated";

  let filtered: Token[];
  if (!q) {
    const cacheKey = `${cat}|${sortKey}|${sortDir}|${risk}|${pad ?? ""}`;
    const hit = snap.sortedCache.get(cacheKey);
    if (hit) {
      filtered = hit;
    } else {
      filtered = filterAndSortTokens(snap.byCat[cat], { query: "", risk, pad, namedPads: snap.namedPads, sortKey, sortDir, allowUnlisted });
      if (snap.sortedCache.size >= 32) snap.sortedCache.clear();
      snap.sortedCache.set(cacheKey, filtered);
    }
  } else {
    filtered = filterAndSortTokens(snap.all, { query: q, risk, pad, namedPads: snap.namedPads, sortKey, sortDir });
  }
  const items = filtered.slice(offset, offset + limit);
  for (const t of items.slice(0, 40)) prefetchIcon(reg.get(t.mint)?.raw.icon);
  return {
    time: snap.at,
    ready: snap.all.length > 0,
    totalIndexed: snap.all.length,
    totalMatched: filtered.length,
    counts: snap.counts,
    pulse: { launched1h: snap.launched1h, graduated1h: snap.graduated1h, clean: snap.clean, byLaunchpad: snap.byLaunchpad },
    offset,
    limit,
    hasMore: offset + items.length < filtered.length,
    items,
  };
}
// ---- search ----
// What we already hold answers first (the lists and the launch registry, no network); Jupiter adds every other
// token on Solana when it can be asked, and its answers are kept for a minute so typing does not spend the budget.
const searched = new Map<string, { at: number; rows: RawToken[] }>();
const MINT_SHAPE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const vol24 = (t: RawToken) => (t.stats24h?.buyVolume || 0) + (t.stats24h?.sellVolume || 0);
function localSearch(q: string): RawToken[] {
  const out = new Map<string, RawToken>();
  if (MINT_SHAPE.test(q)) {
    const hit = reg.get(q)?.raw || fromLists(q) || viewed.get(q)?.raw;
    return hit ? [hit] : [];
  }
  const s = q.toLowerCase();
  const match = (t: RawToken) => s.length === 1 ? (t.symbol || "").toLowerCase() === s : (t.symbol || "").toLowerCase().includes(s) || (t.name || "").toLowerCase().includes(s);
  for (const list of [verified, trending, traded, [...xRaw.values()]]) for (const t of list) if (match(t)) out.set(t.id, t);
  for (const t of nameIndex.find(q, (id) => reg.get(id)?.raw)) {
    if (!out.has(t.id)) out.set(t.id, t);
  }
  return [...out.values()];
}
/** Best first: the exact symbol, then verified, then where the money is. */
export function rankTokens(rows: RawToken[], q: string): RawToken[] {
  const s = q.toLowerCase();
  const score = (t: RawToken) => {
    const sym = (t.symbol || "").toLowerCase();
    return (t.id === q ? 8 : 0) + (sym === s ? 4 : sym.startsWith(s) ? 2 : 0) + (t.isVerified ? 3 : 0);
  };
  return rows.slice().sort((a, b) => score(b) - score(a) || (b.liquidity || 0) - (a.liquidity || 0) || vol24(b) - vol24(a));
}
export async function searchTokens(q: string): Promise<{ items: Token[]; partial: boolean }> {
  startTokens();
  const query = q.trim(), mint = MINT_SHAPE.test(query);
  const key = mint ? query : query.toLowerCase();
  const local = localSearch(query);
  let remote: RawToken[] = [], partial = false;
  const hit = searched.get(key);
  const known = local.some(t => t.symbol?.toLowerCase() === query.toLowerCase() && (t.isVerified || (t.liquidity || 0) >= 2000));
  if (query.length === 1 || (mint && local.length) || known) remote = [];
  else if (hit && Date.now() - hit.at < 60_000) remote = hit.rows;
  else {
    try {
      remote = await jup<RawToken[]>("/search?query=" + encodeURIComponent(query), 6000, "ask", local.length ? 600 : ASK_WAIT);
      if (searched.size > 600) for (const k of [...searched.keys()].slice(0, 200)) searched.delete(k);
      searched.set(key, { at: Date.now(), rows: remote });
    } catch { remote = hit?.rows || []; partial = true; }
  }
  const by = new Map<string, RawToken>();
  for (const t of local) by.set(t.id, t);
  for (const t of remote) by.set(t.id, t);   // Jupiter's row is the fresher one
  const now = Date.now();
  // Every popular ticker has hundreds of dead copies. They stay findable by address, but a name search shows the
  // ones somebody could actually trade, unless that would leave almost nothing.
  let rows = rankTokens([...by.values()], query);
  if (mint) rows = rows.filter((t) => t.id === query);
  else {
    const real = rows.filter((t) => t.isVerified || (t.mcap || 0) >= 5000 || (t.liquidity || 0) >= 2000);
    if (real.length >= 3) rows = real;
  }
  return { items: rows.slice(0, 30).map((t) => shape(t, reg.get(t.id)?.curve ?? null, now)), partial };
}
// ---- one token, for whoever is looking at it ----
// Every open token page asks again every few seconds, so the answer is shared: one Jupiter lookup per token per
// DETAIL_FRESH however many visitors watch it, and when Jupiter cannot be asked the last thing we know is
// served instead of an error page. (The price on the page is live from our own tape, not from here.)
const DETAIL_FRESH = SLOW ? 45_000 : 15_000;
const viewed = new Map<string, { raw: RawToken; at: number }>();    // tokens outside the registry that someone opened
const detailBusy = new Map<string, Promise<RawToken | null | "busy">>();
function fromLists(mint: string): RawToken | null {
  return trending.find((t) => t.id === mint) || traded.find((t) => t.id === mint) || verified.find((t) => t.id === mint) || xRaw.get(mint) || null;
}
/** token: what we know (possibly a few minutes old). busy: Jupiter could not be asked and we know nothing. Neither: no such token. */
/**
 * Icons for tokens shown outside the token lists (Earn's lending, stake and vault rows: vSOL, picoSOL…), learned
 * once: those rows asked /api/tokens/icon/<mint> for mints the registry never saw, got 404 every time and showed
 * letters. One Jupiter search with up to 100 mints, comma-separated, tells all their icons; a mint asked once is not
 * asked again for six hours whatever the answer, so this costs at most one call per list per six hours.
 */
/**
 * Icons the boards could not show (17 Nov audit: Earn's stkeSOL and new pump/bonk tokens answered 404 on the live
 * site, though Jupiter has a logo for each).
 * - A lookup that FAILED (Jupiter's budget or a 429) used to count as asked, and the mint was not asked again for 6
 *   hours: now only an answer counts; a failure is retried after 10 minutes.
 * - A known logo that cannot be downloaded (a launchpad's IPFS or a dead host) now has a second source: Jupiter's own
 *   copy of it, learned in the background and tried next.
 */
const iconAsked = new Map<string, number>();
const iconFailed = new Map<string, number>();
const iconAlt = new Map<string, string>();
const ICON_ASKED_MS = 6 * 3_600_000, ICON_RETRY_MS = 10 * 60_000;
const askable = (m: string, now: number) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m) && now - (iconAsked.get(m) || 0) > ICON_ASKED_MS && now - (iconFailed.get(m) || 0) > ICON_RETRY_MS;
async function askIcons(part: string[], alt: boolean): Promise<number> {
  const now = Date.now();
  let rows: RawToken[];
  try { rows = await jup<RawToken[]>("/search?query=" + part.join(","), 8000, "bg"); }
  catch { for (const m of part) cap(iconFailed.set(m, now), 50_000); return 0; }
  let learned = 0;
  for (const m of part) cap(iconAsked.set(m, now), 50_000);
  for (const r of rows || []) {
    if (!r?.id || !r.icon || !part.includes(r.id)) continue;
    if (alt) { if (r.icon !== iconUrlFor(r.id)) { cap(iconAlt.set(r.id, r.icon), 50_000); learned++; } }
    else { rememberIcon(r.id, r.icon); learned++; }
  }
  return learned;
}
export async function learnIcons(mints: string[]): Promise<number> {
  const now = Date.now();
  const want = [...new Set(mints)].filter((m) => !iconUrlFor(m) && askable(m, now));
  let learned = 0;
  for (let i = 0; i < want.length; i += 100) learned += await askIcons(want.slice(i, i + 100), false);
  return learned;
}
/** A second address for a mint's logo (Jupiter's copy), when the first could not be shown. */
export const iconAltFor = (mint: string) => iconAlt.get(mint) || null;
/**
 * Asks for a logo the icon route could not serve, batched: at most one Jupiter lookup every 5 s, for up to 100 mints,
 * on the background lane (a board draws dozens of icons at once; one lookup each competed with searches people wait on).
 */
const altQueue = new Set<string>();
let altTimer: ReturnType<typeof setTimeout> | null = null;
export function wantIcon(mint: string) {
  // a queue past 500 is someone asking for addresses no board shows: those wait for a quieter moment
  if (iconAlt.has(mint) || !askable(mint, Date.now()) || altQueue.size >= 500) return;
  altQueue.add(mint);
  altTimer ??= setTimeout(async () => {
    const part = [...altQueue].slice(0, 100);
    part.forEach((m) => altQueue.delete(m));
    altTimer = null;
    await askIcons(part, true).catch(() => 0);
    if (altQueue.size) wantIcon([...altQueue][0]);
  }, 5000);
}

export async function tokenLookup(mint: string): Promise<{ token: Token | null; busy: boolean }> {
  const now = Date.now();
  const cached = reg.get(mint), seen = viewed.get(mint);
  let raw: RawToken | null = null, busy = false;
  if (cached && !cached.pending && now - cached.refreshedAt < DETAIL_FRESH) raw = cached.raw;
  else if (seen && now - seen.at < DETAIL_FRESH) raw = seen.raw;
  if (!raw) {
    let ask = detailBusy.get(mint);
    if (!ask) {
      ask = jup<RawToken[]>("/search?query=" + mint, 8000, "ask", ASK_WAIT).then((rows) => {
        const got = rows.find((t) => t.id === mint) || null;
        if (got) {
          // kept wherever the next request will look, whether or not this one is still waiting
          const cur = reg.get(mint);
          if (cur && !cur.pending) { cur.raw = { ...got, launchpad: launchOrigin(got, cur.raw.launchpad) ?? undefined, icon: got.icon || cur.raw.icon }; cur.refreshedAt = Date.now(); nameIndex.set(cur.raw); return cur.raw; }
          else { if (viewed.size > 3000) for (const k of [...viewed.keys()].slice(0, 500)) viewed.delete(k); viewed.set(mint, { raw: got, at: Date.now() }); }
        }
        return got;
      }, () => "busy" as const).finally(() => detailBusy.delete(mint));
      detailBusy.set(mint, ask);
    }
    const known = seen?.raw || cached?.raw || fromLists(mint);
    // Something to show already: answer with it now and let the fresh row land for the next request. Only a token
    // we know nothing about is worth making the visitor wait for.
    const got = known ? await Promise.race([ask, new Promise<undefined>((r) => setTimeout(() => r(undefined), 350))]) : await ask;
    if (got && got !== "busy") raw = got;
    else { raw = known; busy = got === "busy" && !raw; }
  }
  if (!raw) return { token: null, busy };
  let curve = cached?.curve ?? null;
  if ((raw.launchpad || "").startsWith("pump") && !raw.graduatedPool) curve = (await curveProgress([mint])).get(mint) ?? curve;
  const shapedToken = shape(raw, curve);
  // Real-time local node enrichment (et-spotfeed :8925 + et-holders :8920 + live Yellowstone tape)
  // overrides stale Jupiter v2 caches (e.g. price:null or 45s delayed holder/dev counts).
  const [sf, hold] = await Promise.all([
    spotfeedToken(mint),
    localHolderSummary(mint, shapedToken.dev),
  ]);
  const livePrint = tapeLastPrice(mint);
  const supply = raw.circSupply || raw.totalSupply || (hold && hold.totalSupplyRaw !== "0" ? Number(hold.totalSupplyRaw) / 10 ** (raw.decimals ?? 6) : null);
  const livePrice = sf?.price ?? livePrint?.price ?? shapedToken.price;
  if (livePrice && livePrice > 0) {
    shapedToken.price = livePrice;
    if (sf?.mcap && sf.mcap > 0) shapedToken.mcap = sf.mcap;
    else if (supply && supply > 0) shapedToken.mcap = livePrice * supply;
    if (supply && supply > 0) shapedToken.fdv = livePrice * supply;
  }
  if (sf) {
    if (sf.liqUsd != null && sf.liqUsd > 0) shapedToken.liquidity = sf.liqUsd;
    if (sf.curve != null) shapedToken.curve = sf.curve;
    if (sf.vol5m > 0) shapedToken.vol5m = sf.vol5m;
    if (sf.vol1h > 0) shapedToken.vol1h = sf.vol1h;
    if (sf.vol24h > shapedToken.vol24h) shapedToken.vol24h = sf.vol24h;
    if (sf.buys1h > 0) shapedToken.buys1h = sf.buys1h;
    if (sf.sells1h > 0) shapedToken.sells1h = sf.sells1h;
    if (sf.launchpad && !shapedToken.launchpad) shapedToken.launchpad = sf.launchpad;
    if (sf.graduatedPool && !shapedToken.graduatedPool) shapedToken.graduatedPool = sf.graduatedPool;
  }
  if (hold) {
    shapedToken.holders = hold.holders;
    if (hold.top10Pct != null) shapedToken.top10_pct = hold.top10Pct;
    if (hold.devPct != null) shapedToken.dev_pct = hold.devPct;
  }
  return { token: shapedToken, busy: false };
}
export async function tokenDetail(mint: string): Promise<Token | null> { return (await tokenLookup(mint)).token; }

/** The token as the registry already holds it (no network, no Jupiter call); null when we have never seen it. */
export function tokenKnown(mint: string): Token | null {
  const r = reg.get(mint);
  return r ? shaped(r, Date.now()) : null;
}

/** Supply as Jupiter reports it for a token the registry holds (no network). */
export function tokenSupply(mint: string): { circ: number | null; total: number | null } {
  const raw = reg.get(mint)?.raw;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  return { circ: n(raw?.circSupply), total: n(raw?.totalSupply) };
}

export function launchPoolHint(mint: string) {
  const entry = reg.get(mint);
  const raw = entry?.raw || viewed.get(mint)?.raw || fromLists(mint);
  if (!raw) return null;
  const launchpad = launchOrigin(raw);
  return { launchpad, ray: onLaunchLab(launchpad, raw.metaLaunchpad), dbc: launchpad === "met-dbc" || raw.metaLaunchpad === "met-dbc",
    pool: entry?.launchPool ?? llPool.get(mint) ?? null, config: raw.partnerConfig, graduated: !!raw.graduatedAt || !!raw.graduatedPool };
}

export function poolQuoteSymbol(mint: string) {
  if (mint === "So11111111111111111111111111111111111111112") return "SOL";
  if (mint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v") return "USDC";
  return xRaw.get(mint)?.symbol || reg.get(mint)?.raw.symbol || fromLists(mint)?.symbol || mint.slice(0, 4) + "…" + mint.slice(-4);
}

/** Pool addresses we already know for a mint (no network): the launch pool and the graduation pool. */
export function knownPools(mint: string): string[] {
  const raw = reg.get(mint)?.raw;
  return [...new Set([raw?.graduatedPool, reg.get(mint)?.launchPool, llPool.get(mint), raw?.firstPool?.id].filter((p): p is string => !!p && p !== mint))];
}

export function registryStats() { return { tokens: reg.size, pulseAgeMs: pulseSnapshot ? Date.now() - pulseSnapshot.info.time : null }; }
