/**
 * Builds unsigned transactions and returns them to the browser.
 * It never submits an order. Its only key is the gas sponsor's, which pays fees, and Margin account rent that the
 * trader pays back from their first deposit (relay/rentsponsor.mjs).
 */
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { AddressLookupTableAccount, Keypair, TransactionMessage, VersionedTransaction, ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { AccountRole } from "@solana/kit";
import * as venue from "@ellipsis-labs/rise";
import { RENT_SPONSOR_MAX_LAMPORTS, ataOf, createAtaIdempotentIx, createRentLedger, fitDepositWithRepay, repayAtoms, usdcTransferIx } from "./rentsponsor.mjs";

// ---- Isolated Gasless Sponsor Fee-Payer (zero-drain: sponsor pubkey is NEVER passed to any instruction) ----
const SPONSORABLE_KINDS = new Set(["market", "limit", "stop", "cancel", "replace", "scale", "withdraw", "withdraw-sol", "deposit", "deposit-sol", "bracket", "fund", "close-all"]);
const SPONSOR_MIN_BAL = 50_000_000; // 0.05 SOL safety floor
const SPONSOR_WALLET_LOW_SOL = 5_000_000; // auto-sponsor when trader has < 0.005 SOL
const SPONSOR_DAILY_CAP = Math.max(10_000_000, Math.floor(Number(process.env.GAS_SPONSOR_DAILY_SOL || 0.5) * 1e9));
const SPONSOR_PER_WALLET_CAP = 5_000_000; // 0.005 SOL/wallet/day
const SPONSOR_PER_WALLET_TXS = 40;
const SPONSOR_EST_GAS = 80_000;

function loadSponsorKeypair() {
  let raw = (process.env.GAS_SPONSOR_SECRET || "").trim();
  if (!raw) {
    const file = (process.env.GAS_SPONSOR_KEYPAIR_FILE || "").trim();
    if (file) {
      try { raw = readFileSync(file, "utf8").trim(); } catch { return null; }
    }
  }
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr) && arr.length === 64 && arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return Keypair.fromSecretKey(Uint8Array.from(arr));
    }
  } catch { /* invalid key format */ }
  return null;
}
const sponsorKp = loadSponsorKeypair();
// Margin account activations paid by the sponsor and paid back from the first deposit (relay/rentsponsor.mjs)
const RENT_SPONSOR_DAILY = Math.max(0, Math.floor(Number(process.env.RENT_SPONSOR_DAILY ?? 20)));
const rentLedger = createRentLedger(process.env.RENT_LEDGER_FILE || "/var/lib/everytick/rent-sponsor.json");
const sponsorBalCache = { at: 0, lamports: 0, inflight: null };
const walletBalCache = new Map();
const walletBalInflight = new Map();
const sponsorUse = { day: 0, total: 0, wallets: new Map() };

function rollSponsorDay(now = Date.now()) {
  const d = Math.floor(now / 86_400_000);
  if (d !== sponsorUse.day) {
    sponsorUse.day = d;
    sponsorUse.total = 0;
    sponsorUse.wallets.clear();
  }
}

export function isRelaySponsorSafe(ixs, sponsorPubkey) {
  if (!sponsorPubkey || !Array.isArray(ixs) || !ixs.length) return false;
  const target = typeof sponsorPubkey === "string" ? sponsorPubkey : sponsorPubkey.toBase58();
  for (const ix of ixs) {
    const keys = ix?.keys || ix?.accounts || [];
    for (const k of keys) {
      const pk = typeof k?.pubkey === "string" ? k.pubkey : k?.pubkey?.toBase58?.() || String(k?.address || "");
      if (pk === target) return false;
    }
  }
  return true;
}

function sponsorCanSpend(wallet, cost = SPONSOR_EST_GAS, now = Date.now()) {
  rollSponsorDay(now);
  if (sponsorUse.total + cost > SPONSOR_DAILY_CAP) return false;
  const u = sponsorUse.wallets.get(wallet);
  if (u && (u.count + 1 > SPONSOR_PER_WALLET_TXS || u.lamports + cost > SPONSOR_PER_WALLET_CAP)) return false;
  return true;
}

function sponsorRecord(wallet, cost = SPONSOR_EST_GAS, now = Date.now()) {
  rollSponsorDay(now);
  sponsorUse.total += cost;
  const prev = sponsorUse.wallets.get(wallet);
  if (prev) { prev.lamports += cost; prev.count += 1; }
  else {
    if (sponsorUse.wallets.size > 20_000) sponsorUse.wallets.clear();
    sponsorUse.wallets.set(wallet, { lamports: cost, count: 1 });
  }
}

function refreshSponsorBalance() {
  if (!sponsorKp) return Promise.resolve(0);
  if (sponsorBalCache.inflight) return sponsorBalCache.inflight;
  sponsorBalCache.inflight = rpcCall("getBalance", [sponsorKp.publicKey.toBase58(), { commitment: "confirmed" }])
    .then((r) => {
      sponsorBalCache.lamports = Math.max(0, Number(r?.value || 0));
      sponsorBalCache.at = Date.now();
      return sponsorBalCache.lamports;
    })
    .catch(() => sponsorBalCache.lamports)
    .finally(() => { sponsorBalCache.inflight = null; });
  return sponsorBalCache.inflight;
}

async function sponsorBalance() {
  if (!sponsorKp) return 0;
  const age = Date.now() - sponsorBalCache.at;
  if (sponsorBalCache.at > 0 && age < 120_000) {
    if (age > 20_000) void refreshSponsorBalance();
    return sponsorBalCache.lamports;
  }
  return refreshSponsorBalance();
}

function refreshWalletLamports(wallet) {
  let p = walletBalInflight.get(wallet);
  if (p) return p;
  p = rpcCall("getBalance", [wallet, { commitment: "processed" }])
    .then((r) => {
      const lamports = Math.max(0, Number(r?.value || 0));
      if (walletBalCache.size > 5_000) walletBalCache.clear();
      walletBalCache.set(wallet, { at: Date.now(), lamports });
      return lamports;
    })
    .catch(() => walletBalCache.get(wallet)?.lamports ?? Number.POSITIVE_INFINITY)
    .finally(() => { walletBalInflight.delete(wallet); });
  walletBalInflight.set(wallet, p);
  return p;
}

async function walletLamportsCached(wallet) {
  const now = Date.now();
  const hit = walletBalCache.get(wallet);
  if (hit && now - hit.at < 45_000) {
    if (now - hit.at > 4_000) void refreshWalletLamports(wallet);
    return hit.lamports;
  }
  return refreshWalletLamports(wallet);
}

async function pickSponsor(authority, kind, feePayer, ixs, gasless, positionAuthority) {
  const allowedPayer = feePayer === authority || (Boolean(positionAuthority) && feePayer === positionAuthority);
  if (!sponsorKp || gasless === false || !allowedPayer || !SPONSORABLE_KINDS.has(kind)) return null;
  if (!isRelaySponsorSafe(ixs, sponsorKp.publicKey)) return null;
  if (!sponsorCanSpend(authority, SPONSOR_EST_GAS)) return null;
  const threshold = feePayer === authority ? SPONSOR_WALLET_LOW_SOL : 1_200_000;
  const [sBal, wBal] = await Promise.all([sponsorBalance(), gasless === true ? Promise.resolve(0) : walletLamportsCached(feePayer)]);
  if (sBal < SPONSOR_MIN_BAL) return null;
  if (gasless !== true && wBal >= threshold) return null;
  return sponsorKp;
}

const port = Number(process.env.RELAY_PORT || 8791);
const webUrl = (process.env.WEB_URL || "http://127.0.0.1:" + (process.env.WEB_PORT || "3110")).replace(/\/$/, "");
const api = (process.env.DATA_API_URL || "").replace(/\/$/, "");
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
function parseSourceIps(raw = process.env.RPC_SOURCE_IPS || "") {
  const out = [];
  for (const part of String(raw).split(",")) {
    const ip = part.trim();
    if (IPV4.test(ip) && !out.includes(ip)) out.push(ip);
  }
  return out;
}
const phoenixSources = parseSourceIps();
const phoenixAgents = new Map();
const phoenixRestUntil = new Map();
let phoenixSourceAt = 0;

function agentFor(source) {
  let agent = phoenixAgents.get(source);
  if (!agent) {
    agent = new https.Agent({ keepAlive: true, maxSockets: 6, localAddress: source });
    phoenixAgents.set(source, agent);
  }
  return agent;
}

function rawHttpRequest(source, url, init = {}, timeoutMs = 10_000) {
  const u = new URL(url);
  if (!source || u.protocol !== "https:") {
    return fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) }).then(async (r) => ({
      ok: r.ok,
      status: r.status,
      retryAfter: Number(r.headers.get("retry-after")) || 0,
      text: await r.text(),
    }));
  }
  const method = (init.method || "GET").toUpperCase();
  const body = init.body != null ? (typeof init.body === "string" ? init.body : String(init.body)) : undefined;
  const headers = { ...(init.headers || {}) };
  if (body !== undefined && !("content-length" in headers) && !("Content-Length" in headers)) {
    headers["content-length"] = String(Buffer.byteLength(body));
  }
  return new Promise((resolve, reject) => {
    const req = https.request(
      { method, hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, agent: agentFor(source), localAddress: source, headers, timeout: timeoutMs },
      (res) => {
        const parts = [];
        res.on("data", (c) => parts.push(c));
        res.on("end", () => {
          const status = res.statusCode || 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            retryAfter: Number(res.headers["retry-after"]) || 0,
            text: Buffer.concat(parts).toString("utf8"),
          });
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (body !== undefined) req.end(body);
    else req.end();
  });
}

/**
 * Phoenix HTTP API helper: isolates order/registration traffic onto the host's clean secondary EIPs
 * (RPC_SOURCE_IPS) so background traffic on the primary IP never triggers 429s, and fails over
 * across every clean IP + respects retry-after before returning 429.
 */
async function phoenixApi(path, init = {}, timeoutMs = 10_000) {
  const url = api + path;
  const cleanPool = phoenixSources.length ? phoenixSources : [""];
  const startedAt = Date.now();
  let last = null;
  for (let round = 0; round < 3; round++) {
    let now = Date.now();
    let triedInRound = 0;
    const start = phoenixSourceAt % cleanPool.length;
    for (let k = 0; k < cleanPool.length; k++) {
      const idx = (start + k) % cleanPool.length;
      const src = cleanPool[idx];
      if ((phoenixRestUntil.get(src) || 0) > now) continue;
      triedInRound++;
      try {
        const res = await rawHttpRequest(src, url, init, Math.max(2500, timeoutMs - (Date.now() - startedAt)));
        if (res.status === 429) {
          const waitMs = Math.max(1500, Math.min(8_000, (res.retryAfter || 2) * 1000));
          phoenixRestUntil.set(src, Date.now() + waitMs);
          last = res;
          continue;
        }
        phoenixSourceAt = (idx + 1) % cleanPool.length;
        return {
          ok: res.ok,
          status: res.status,
          text: async () => res.text,
          json: async () => JSON.parse(res.text),
        };
      } catch (e) {
        phoenixRestUntil.set(src, Date.now() + 1500);
        last = { ok: false, status: 503, retryAfter: 1, text: String(e?.message || e) };
      }
    }
    if (triedInRound === 0) {
      let earliestSrc = cleanPool[0];
      let earliestUntil = phoenixRestUntil.get(earliestSrc) || 0;
      for (const s of cleanPool) {
        const u = phoenixRestUntil.get(s) || 0;
        if (u < earliestUntil) { earliestUntil = u; earliestSrc = s; }
      }
      const waitMs = Math.max(150, Math.min(2500, earliestUntil - Date.now()));
      if (Date.now() - startedAt + waitMs < timeoutMs - 1500) {
        await new Promise((ok) => setTimeout(ok, waitMs));
        phoenixRestUntil.delete(earliestSrc);
        continue;
      }
    }
    if (round < 2 && last?.status === 429) {
      const waitMs = Math.max(450, Math.min(2000, (last.retryAfter || 1.5) * 1000));
      if (Date.now() - startedAt + waitMs < timeoutMs - 1500) {
        await new Promise((ok) => setTimeout(ok, waitMs));
        continue;
      }
    }
    break;
  }
  if (phoenixSources.length && (!last || last.status === 429 || last.status >= 500)) {
    try {
      const fallbackRes = await rawHttpRequest("", url, init, Math.max(2500, timeoutMs - (Date.now() - startedAt)));
      if (fallbackRes.ok || !last) last = fallbackRes;
    } catch { /* keep last */ }
  }
  const res = last || { ok: false, status: 503, text: "{}" };
  return {
    ok: res.ok,
    status: res.status,
    text: async () => res.text,
    json: async () => JSON.parse(res.text),
  };
}
// SOLANA_RPC may list several endpoints, comma separated: the first is used, the rest take over on errors
const rpcs = (process.env.SOLANA_RPC || "https://api.mainnet.solana.com").split(",").map((x) => x.trim()).filter(Boolean);
const rpc = rpcs[0];
let rpcAt = 0;
if (!api) {
  console.error("DATA_API_URL is not set");
  process.exit(1);
}

const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const builder = process.env.EVERYTICK_BUILDER_PUBKEY || "";
const referralCode = (process.env.EVERYTICK_PHOENIX_REFERRAL_CODE || "").trim();
// The venue's client reads the chain through this process's own lane (/rpc below), which takes every endpoint in
// SOLANA_RPC in turn: with only the first endpoint, a public RPC answering 429 stopped every order (found on the
// standby, 2026-11-16, where all lanes are public).
const lane = rpcs.length > 1 && process.env.RELAY_NO_LISTEN !== "1" ? "http://127.0.0.1:" + port + "/rpc" : rpcs[0];
// When Phoenix REST API returns 429, rise's exchange cache falls back to RPC and by default polls all 110+ giant
// market accounts (~220 MB of base64 JSON) every few seconds, saturating CPU and stalling /tx for 2-7 seconds!
// Disabling background RPC poll (pollIntervalMs: 0, ttlMs: 30 min) and using direct local Agave RPC eliminates
// the 80% CPU storm completely while preserving full RPC fallback resilience.
const isLocalRpc = /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(rpcs[0] || "");
const exchangeMetadata = {
  rpc: {
    url: isLocalRpc ? rpcs[0] : lane,
    enabled: true,
    pollIntervalMs: 0,
    ttlMs: 30 * 60_000,
  },
};
const client = venue.createPhoenixClient({
  apiUrl: api,
  rpcUrl: lane,
  ws: false,
  exchangeMetadata,
  flight: KEY.test(builder) ? { builderAuthority: builder } : undefined,
});
/** Direct Phoenix client without the Flight builder-fee proxy: used ONLY as fallback when an order itself succeeds
 * in simulation and Flight's USDC fee transfer fails (e.g. SOL-only collateral accounts with $0 withdrawable USDC). */
const directClient = KEY.test(builder)
  ? venue.createPhoenixClient({ apiUrl: api, rpcUrl: lane, ws: false, exchangeMetadata })
  : client;
let ready = null;
let directReady = null;
/** Exchange metadata; a failed load is retried on the next request instead of being kept forever. */
function venueReady() {
  if (!ready) ready = client.exchange.ready().catch((e) => { ready = null; throw e; });
  return ready;
}
function directVenueReady() {
  if (directClient === client) return venueReady();
  if (!directReady) directReady = directClient.exchange.ready().catch((e) => { directReady = null; throw e; });
  return directReady;
}

/** True when the Phoenix order succeeded and only Flight's builder-fee USDC transfer failed (e.g. SOL collateral). */
function isFlightFeeFailure(logs = []) {
  const text = logs.join("\n");
  return (/Phoenix Flight: Proxy|F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W/.test(text)
    && /Transfer Collateral/.test(text)
    && /MarginInsufficientCollateral|insufficient collateral for withdrawal|0x5004/i.test(text));
}

function toIx(ix) {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programAddress || ix.programId),
    keys: (ix.accounts || ix.keys || []).map((a) => ({
      pubkey: new PublicKey(a.address || a.pubkey),
      isSigner: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER || a.isSigner === true,
      isWritable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER || a.isWritable === true,
    })),
    data: Buffer.from(ix.data),
  });
}

async function flightFields() {
  if (!KEY.test(builder)) return {};
  await venueReady();
  const trader = await client.pda.getTraderAddress({ authority: builder, traderPdaIndex: 0, subaccountIndex: 0 });
  return { flightBuilderAuthority: builder, flightFeeCollectorTrader: trader };
}

/**
 * JSON-RPC with failover: each endpoint gets one try (plus one short retry on 429), starting from the
 * last one that worked.
 */
async function rpcCall(method, params) {
  let last = null;
  for (let k = 0; k < rpcs.length; k++) {
    const idx = (rpcAt + k) % rpcs.length;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(rpcs[idx], {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(8000),
        });
        if (r.status === 429) { last = new Error("rate limited"); await new Promise((ok) => setTimeout(ok, 250 + attempt * 500)); continue; }
        const j = await r.json();
        if (j.error) { last = new Error(j.error.message || "rpc error"); if (/rate|limit|429/i.test(last.message)) { await new Promise((ok) => setTimeout(ok, 300)); continue; } throw last; }
        rpcAt = idx;
        return j.result;
      } catch (e) {
        last = e;
        if (e?.name !== "TimeoutError" && !/fetch failed|ECONN|rate|limit|socket/i.test(String(e?.message))) throw e;
        break;
      }
    }
  }
  const e = new Error("network");
  e.network = true;
  e.cause = last;
  throw e;
}

const HELIUS_TIP_ACCOUNTS = [
  "4ACfpUFoaSD9bfPdeu6DBt89gB6ENTeHBXCAi87NhDEE", "D2L6yPZ2FmmmTKPgzaMKdhu6EWZcTpLy1Vhx8uvZe7NZ", "9bnz4RShgq1hAnLnZbP8kbgBg1kEmcJBYQq3gQbmnSta",
  "5VY91ws6B2hMmBFRsXkoAAdsPHBJwRfBht4DXox3xkwn", "2nyhqdwKcJZR2vcqCyrYsaPVdAnFoJjiksCXJ7hfEYgD", "2q5pghRs6arqVjRvT5gfgWfWcHWmw1ZuCzphgd5KfWGJ",
  "wyvPkWjVZz1M8fHQnMMCDTQDbkManefNNhweYk5WkcF", "3KCKozbAaF75qEU33jtzozcJ29yJuaLJTy2jFdzUY8bT", "4vieeGHPYPG2MmyPRcYjdiDmmhN3ww7hsFNap8pVN3Ey",
  "4TQLFNWK8AovT1gFvda5jfw2oJeRMKEmw7aH6MGBJ3or",
];
const SWQOS_TIP_LAMPORTS = 5_000;
const SWQOS_MIN_WALLET_LAMPORTS = 10_000_000; // only add 0.000005 SOL tip when feePayer holds >= 0.01 SOL
const PHOENIX_PROGRAM = process.env.PHOENIX_PROGRAM_ID || "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy";
const FAST_CU_BUDGET = { market: 280_000, limit: 260_000, cancel: 180_000, "cancel-all": 260_000, replace: 320_000, bracket: 340_000, scale: 450_000 };

const hashCache = { at: 0, hash: "", inflight: null };
async function refreshBlockhash() {
  if (hashCache.inflight) return hashCache.inflight;
  hashCache.inflight = rpcCall("getLatestBlockhash", [{ commitment: "confirmed" }])
    .then((res) => {
      const hash = res?.value?.blockhash;
      if (hash) { hashCache.at = Date.now(); hashCache.hash = hash; }
      return hash || hashCache.hash;
    })
    .finally(() => { hashCache.inflight = null; });
  return hashCache.inflight;
}
async function blockhash() {
  const age = Date.now() - hashCache.at;
  if (hashCache.hash && age < 2500) {
    if (age > 900) void refreshBlockhash().catch(() => undefined);
    return hashCache.hash;
  }
  const hash = await refreshBlockhash();
  if (!hash) throw Object.assign(new Error("network"), { network: true });
  return hash;
}

/**
 * Globally propagated `finalized` blockhash (~12s seasoned, ~48s remaining validity) for co-signed
 * onboarding transactions submitted to Phoenix's cross-region `/v1/exchange/send-register-ixs` endpoint,
 * eliminating `BlockhashNotFound` rejections when our Frankfurt Agave node leads US-East RPCs by 1-3 slots.
 */
const finalizedHashCache = { at: 0, hash: "", inflight: null };
async function finalizedBlockhash() {
  const age = Date.now() - finalizedHashCache.at;
  if (finalizedHashCache.hash && age < 4000) {
    if (age > 1500 && !finalizedHashCache.inflight) {
      finalizedHashCache.inflight = rpcCall("getLatestBlockhash", [{ commitment: "finalized" }])
        .then((res) => {
          const h = res?.value?.blockhash;
          if (h) { finalizedHashCache.at = Date.now(); finalizedHashCache.hash = h; }
        })
        .catch(() => undefined)
        .finally(() => { finalizedHashCache.inflight = null; });
    }
    return finalizedHashCache.hash;
  }
  if (!finalizedHashCache.inflight) {
    finalizedHashCache.inflight = rpcCall("getLatestBlockhash", [{ commitment: "finalized" }])
      .then((res) => {
        const h = res?.value?.blockhash;
        if (h) { finalizedHashCache.at = Date.now(); finalizedHashCache.hash = h; }
        return h || finalizedHashCache.hash;
      })
      .finally(() => { finalizedHashCache.inflight = null; });
  }
  const h = await finalizedHashCache.inflight.catch(() => "");
  return h || blockhash();
}

export function isTransientRegisterError(status, errCode, message) {
  if (status === 429 || status >= 500) return true;
  const text = String(errCode || "") + " " + String(message || "");
  return /rate.?limit|BlockhashNotFound|blockhash|NodeIsBehind|timeout|timed out|unavailable|try again|rpc|connection|reset|503|502|504/i.test(text);
}

/**
 * Priority fee in micro-lamports per CU: background-refreshed baseline + stale-while-revalidate per (speed, scope),
 * so order preparation reads memory in 0 ms instead of stalling on getRecentPrioritizationFees.
 */
const feeCache = new Map();
const feeRefreshing = new Set();
async function computePriorityFee(writable, speed) {
  const min = Number(process.env.CU_PRICE_MIN || 20_000);
  const max = Number(process.env.CU_PRICE_MAX || 2_000_000);
  let fee = Number(process.env.CU_PRICE || 50_000);
  try {
    const rows = await rpcCall("getRecentPrioritizationFees", [writable.slice(0, 64)]);
    const paid = (rows || []).map((r) => r.prioritizationFee).filter((x) => x > 0).sort((a, b) => a - b);
    const q = speed === "fast" ? 0.95 : 0.75;
    if (paid.length) fee = paid[Math.min(paid.length - 1, Math.floor(paid.length * q))];
    if (speed === "fast") fee = Math.max(fee * 2, Number(process.env.CU_PRICE_FAST_MIN || 200_000));
  } catch { if (speed === "fast") fee = Math.max(fee * 4, 200_000); }
  return Math.max(min, Math.min(max, Math.round(fee)));
}
async function priorityFee(writable, speed = "standard", scope = "") {
  const key = speed + ":" + (scope || writable.slice(0, 3).sort().join(","));
  const hit = feeCache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < 30_000) {
    if (now - hit.at > 5000 && !feeRefreshing.has(key)) {
      feeRefreshing.add(key);
      void computePriorityFee(writable, speed).then((fee) => { feeCache.set(key, { at: Date.now(), fee }); }).catch(() => undefined).finally(() => feeRefreshing.delete(key));
    }
    return hit.fee;
  }
  const baseHit = feeCache.get(speed + ":global");
  if (baseHit && now - baseHit.at < 30_000) {
    if (!feeRefreshing.has(key)) {
      feeRefreshing.add(key);
      void computePriorityFee(writable, speed).then((fee) => { feeCache.set(key, { at: Date.now(), fee }); }).catch(() => undefined).finally(() => feeRefreshing.delete(key));
    }
    return baseHit.fee;
  }
  const fee = await computePriorityFee(writable, speed);
  feeCache.set(key, { at: Date.now(), fee });
  if (feeCache.size > 200) feeCache.delete(feeCache.keys().next().value);
  return fee;
}

const altCache = { at: 0, alts: null, inflight: null };
async function cachedPhoenixAlts() {
  if (altCache.alts && Date.now() - altCache.at < 300_000) return altCache.alts;
  if (altCache.inflight) return altCache.inflight;
  altCache.inflight = rpcCall("getAccountInfo", [phoenixTable.toBase58(), { encoding: "base64", commitment: "confirmed" }])
    .then((table) => {
      const alts = table?.value?.owner === "AddressLookupTab1e1111111111111111111111111"
        ? [new AddressLookupTableAccount({ key: phoenixTable, state: AddressLookupTableAccount.deserialize(Buffer.from(table.value.data[0], "base64")) })]
        : [];
      if (alts.length) { altCache.alts = alts; altCache.at = Date.now(); }
      return alts;
    })
    .finally(() => { altCache.inflight = null; });
  return altCache.inflight;
}

/** True when simulation or preflight failed because the trader's Phoenix subaccount 0 is not registered yet. */
function isMissingTraderAccount(logs = [], msg = "") {
  const combined = (Array.isArray(logs) ? logs.join("\n") : "") + "\n" + String(msg || "");
  if (/insufficient (funds|lamports)|Transfer: insufficient/i.test(combined)) return false;
  return /Open your Phoenix account|Trader.*not (found|initialized)|AccountNotInitialized|custom program error: 0xbc4/i.test(combined);
}

/** Extract exact wallet lamport shortfall from Solana simulation logs when an instruction lacks native SOL. */
function parseLamportShortfall(err, logs = []) {
  const text = Array.isArray(logs) ? logs.join("\n") : "";
  const lam = /Transfer: insufficient lamports (\d+), need (\d+)/i.exec(text);
  if (lam) {
    return { haveLamports: Number(lam[1]), needLamports: Number(lam[2]) };
  }
  if (/insufficient (funds|lamports)|Attempt to debit an account but found no record of a prior credit/i.test(text) || err === "AccountNotFound") {
    return { haveLamports: 0, needLamports: 2_500_000 };
  }
  return null;
}

/** Readable reason from a failed simulation (program logs). */
function reasonOf(err, logs = []) {
  const text = logs.join("\n");
  if (isMissingTraderAccount(logs)) {
    return "Open your Margin account first to place this order.";
  }
  const ember = /EmberError: (\d+) - ([^\n]+)/.exec(text);
  if (ember) {
    if (/Insufficient balance/i.test(ember[2])) return "Not enough USDC in your wallet for this deposit.";
    return ember[2].replace(/\. Expected.*$/, "") + ".";
  }
  const lam = /Transfer: insufficient lamports (\d+), need (\d+)/i.exec(text);
  if (lam) {
    const haveNum = Number(lam[1]);
    const needNum = Number(lam[2]);
    const have = (haveNum / 1e9).toFixed(4);
    const need = (needNum / 1e9).toFixed(4);
    if (needNum >= 24_000_000) {
      return `Opening a new Margin subaccount requires ${need} SOL refundable account deposit (${have} SOL in wallet). Swap $2.50 USDC to SOL or use Cross margin.`;
    }
    if (needNum >= 10_000_000) {
      return `First-time TP/SL setup requires ${need} SOL refundable account deposit (${have} SOL in wallet). Swap $1.50 USDC to SOL or place the order without TP/SL.`;
    }
    return `Your wallet needs a little SOL for network fees (${have} SOL in wallet, needs ${need} SOL). SOL inside Phoenix cannot pay wallet fees.`;
  }
  if (/insufficient (funds|lamports)|Attempt to debit an account but found no record of a prior credit/i.test(text) || err === "AccountNotFound") {
    return "Your wallet needs a little SOL for network fees. SOL inside Phoenix cannot pay wallet fees.";
  }
  const rules = [
    [/insufficient.*(margin|collateral)|margin.*insufficient|InsufficientMargin|initial margin/i, "Not enough margin for this order. Lower the size or add funds."],
    [/reduce.?only/i, "Reduce-only: this order would open or grow a position."],
    [/post.?only|would cross/i, "Post-only: this price would trade immediately. Move it away from the book."],
    [/Value out of bounds|exceeds.*(max|limit)|too large/i, "That size is larger than this market allows."],
    [/below.*minimum|min(imum)? (order|size)|too small|size must be non-zero/i, "That size is below this market's minimum."],
    [/does not meet minimum requirements/i, "No liquidity matched within your price limit, or your account lacks free margin for 1 lot."],
    [/Position not found/i, "There is no open position in this market."],
    [/market.*(closed|paused|halt|not active)|trading.*(halt|paused)/i, "This market is not trading right now."],
    [/withdraw.*(exceed|more than)|withdrawable/i, "That is more than you can withdraw right now."],
    [/price band|outside.*band|slippage/i, "The price moved past your limit. Try again."],
  ];
  for (const [re, msg] of rules) if (re.test(text)) return msg;
  if (/signer|authority|privilege|Missing required signature|0x1770|not authorized/i.test(text) || /MissingRequiredSignature|PrivilegeEscalation/.test(JSON.stringify(err || ""))) {
    return "This key is not allowed to act on the account. If one-click is on, turn it off and on again.";
  }
  const last = logs.filter((l) => /^Program log: /.test(l) && !/Instruction:|invoke|consumed|success/i.test(l)).pop();
  return last ? "The exchange rejected this: " + last.replace(/^Program log: /, "").replace(/^"|"$/g, "").slice(0, 140) : "The exchange would reject this order.";
}

/**
 * Build, then simulate before anyone is asked to sign: a transaction that would fail comes back as a
 * readable message instead of a wallet prompt, and the compute limit is set from what it actually used.
 * SIMULATE=0 turns the check off (the transaction then gets a fixed 400k CU budget).
 */
async function pack(feePayer, ixs, extra = [], opts = {}) {
  const speed = opts.speed === "fast" ? "fast" : "standard";
  const wantTip = !opts.noTip && !opts.sponsorKp && process.env.PERP_SWQOS_TIP !== "0" && (speed === "fast" || !!opts.sessionPayer);
  const [hash, payerLamports] = await Promise.all([
    blockhash(),
    (wantTip || opts.skipSimulation) ? walletLamportsCached(feePayer).catch(() => Infinity) : Promise.resolve(Infinity),
  ]);
  if (opts.skipSimulation && opts.sessionPayer && Number.isFinite(payerLamports) && payerLamports < 200_000) {
    const e = new Error("Your one-click order key is out of SOL for network fees. Turn one-click off to trade with your wallet, or re-enable it.");
    e.simulated = true;
    e.code = "session-low-sol";
    throw e;
  }
  const tipIx = wantTip && Number.isFinite(payerLamports) && payerLamports >= SWQOS_MIN_WALLET_LAMPORTS
    ? SystemProgram.transfer({
      fromPubkey: new PublicKey(feePayer),
      toPubkey: new PublicKey(HELIUS_TIP_ACCOUNTS[Math.floor(Math.random() * HELIUS_TIP_ACCOUNTS.length)]),
      lamports: SWQOS_TIP_LAMPORTS,
    })
    : null;
  const build = (units, price) => {
    const tx = new Transaction({ feePayer: new PublicKey(feePayer), recentBlockhash: hash });
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units }));
    tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }));
    for (const ix of ixs) tx.add(toIx(ix));
    for (const ix of extra) tx.add(ix);
    if (tipIx) tx.add(tipIx);
    return tx;
  };
  const scope = opts.symbol ? String(opts.symbol).toUpperCase() : "";
  const probe = opts.skipSimulation ? null : build(1_400_000, 1);
  const writable = probe ? [...new Set(probe.instructions.flatMap((ix) => ix.keys.filter((k) => k.isWritable).map((k) => k.pubkey.toBase58())))] : [PHOENIX_PROGRAM];
  const feeP = priorityFee(writable, speed, scope);
  let units = opts.cuBudget || 400_000;
  if (process.env.SIMULATE !== "0" && !opts.skipSimulation && probe) {
    const wire = probe.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
    let v = null;
    try {
      v = (await rpcCall("simulateTransaction", [wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "processed" }]))?.value;
    } catch { v = null; /* simulation unavailable: fall through with a fixed budget */ }
    if (v?.err) {
      const logs = v.logs || [];
      const shortfall = parseLamportShortfall(v.err, logs);
      const isSolShort = shortfall !== null;
      const msg = isSolShort && opts.sessionPayer
        ? "Your one-click order key is out of SOL for network fees. Turn one-click off to trade with your wallet, or re-enable it."
        : reasonOf(v.err, logs);
      const e = new Error(msg);
      e.simulated = true;
      e.flightFee = isFlightFeeFailure(logs);
      if (isSolShort && opts.sessionPayer) {
        e.code = "session-low-sol";
        if (shortfall) {
          e.haveLamports = shortfall.haveLamports;
          e.needLamports = shortfall.needLamports;
        }
      } else if (isMissingTraderAccount(logs, msg)) {
        e.code = "account";
      } else if (shortfall) {
        e.code = "low-sol";
        e.haveLamports = shortfall.haveLamports;
        e.needLamports = shortfall.needLamports;
      }
      e.logs = logs;
      throw e;
    }
    if (v?.unitsConsumed) units = Math.min(1_400_000, Math.ceil(v.unitsConsumed * 1.2) + 10_000);
  }
  const price = await feeP;
  const tx = build(units, price);
  if (opts.sponsorKp) {
    tx.partialSign(opts.sponsorKp);
    if (opts.sponsorFor) sponsorRecord(opts.sponsorFor, SPONSOR_EST_GAS);
  }
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
}

/** base lot decimals per market: in-memory from exchange metadata first, Phoenix API only as fallback */
const lotCache = { at: 0, map: new Map() };
async function lotDecimals(symbol) {
  try {
    await venueReady();
    const m = client.exchange.market(symbol);
    if (m && Number.isFinite(Number(m.baseLotsDecimals))) return Number(m.baseLotsDecimals);
  } catch { /* fallback below */ }
  if (Date.now() - lotCache.at > 3_600_000 || !lotCache.map.size) {
    try {
      const r = await phoenixApi("/v1/view/exchange/markets", {}, 6000);
      const j = await r.json();
      const rows = Array.isArray(j) ? j : j.markets || [];
      const next = new Map();
      for (const m of rows) if (m?.symbol != null && m.baseLotsDecimals != null) next.set(String(m.symbol).toUpperCase(), Number(m.baseLotsDecimals));
      if (next.size) { lotCache.map = next; lotCache.at = Date.now(); }
    } catch { /* keep what we have */ }
  }
  const d = lotCache.map.get(symbol);
  return Number.isFinite(d) ? d : NaN;
}

/** Server-side mark for slippage limits: stale-while-revalidate from local web process (0ms hot-path read), API as fallback. */
const markCache = { at: 0, marks: new Map(), inflight: null };
/**
 * A position's size in base lots, for capping a reduce-only order. Read from the trader account on chain at `processed`
 * commitment (so closing immediately after opening sees the fill 1-2 slots earlier without waiting for `confirmed`);
 * Phoenix's API only when the chain cannot be read or the account quotes with splines.
 */
async function positionLots(authority, symbol, sub) {
  try {
    await venueReady();
    const market = client.exchange.market(symbol);
    if (market && Number.isInteger(market.assetId)) {
      const address = await venue.getPhoenixTraderSubaccountAddress({ authority, traderPdaIndex: 0, subaccountIndex: sub });
      const info = await rpcCall("getAccountInfo", [String(address), { encoding: "base64", commitment: "processed" }]);
      if (!info?.value) return 0;
      const trader = venue.decodeTrader(new Uint8Array(Buffer.from(info.value.data[0], "base64")));
      // a spline maker's fills settle into its account later: its size comes from the API below
      if (!(Number(trader.numMarketsWithSplines) > 0)) {
        const entry = (trader.positions?.entries || []).find((e) => Number(e.key) === market.assetId);
        return entry ? Number(entry.value.baseLotPosition) : 0;
      }
    }
  } catch { /* the API below */ }
  const state = await phoenixApi("/v1/trader/state/" + authority + "?traderPdaIndex=0", {}, 6000).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!state) return null;
  const acct = (state.snapshot?.subaccounts || []).find((x) => x.subaccountIndex === sub);
  const pos = (acct?.positions || []).find((p) => p.symbol === symbol);
  return Number(pos?.basePositionLots || 0);
}

function refreshServerMarks() {
  if (markCache.inflight) return markCache.inflight;
  markCache.inflight = (async () => {
    let loaded = false;
    try {
      const r = await fetch(webUrl + "/api/live/markets", { cache: "no-store", signal: AbortSignal.timeout(1200) });
      if (r.ok) {
        const j = await r.json();
        const rows = Array.isArray(j?.markets) ? j.markets : [];
        const next = new Map();
        for (const row of rows) {
          const sym = String(row.symbol || "").toUpperCase();
          const px = Number(row.mark ?? row.oracle ?? row.mid);
          if (sym && px > 0) next.set(sym, px);
        }
        if (next.size) { markCache.marks = next; markCache.at = Date.now(); loaded = true; }
      }
    } catch { /* fallback below */ }
    if (!loaded) {
      try {
        const r = await phoenixApi("/v1/markets/stats/latest", {}, 4000);
        const j = await r.json();
        const rows = Array.isArray(j) ? j : j.markets || j.data || Object.values(j || {});
        const next = new Map();
        for (const row of rows) {
          const sym = String(row.symbol || row.market || "").toUpperCase();
          const px = Number(row.mark_price ?? row.markPrice ?? row.mark ?? row.oracle_price);
          if (sym && px > 0) next.set(sym, px);
        }
        if (next.size) { markCache.marks = next; markCache.at = Date.now(); }
      } catch { /* use what we have */ }
    }
  })().finally(() => { markCache.inflight = null; });
  return markCache.inflight;
}

async function serverMark(symbol) {
  const age = Date.now() - markCache.at;
  if (markCache.marks.size > 0 && age < 15_000) {
    if (age > 1200) void refreshServerMarks();
    return markCache.marks.get(symbol) || null;
  }
  await refreshServerMarks();
  return markCache.marks.get(symbol) || null;
}

const bookTouchCache = new Map();
const bookTouchInflight = new Map();
function refreshBookTouch(key) {
  let p = bookTouchInflight.get(key);
  if (p) return p;
  p = (async () => {
    let snap = null;
    try {
      const r = await fetch(webUrl + "/api/live/book?symbol=" + encodeURIComponent(key), { cache: "no-store", signal: AbortSignal.timeout(800) });
      if (r.ok) {
        const j = await r.json();
        if (j?.book) snap = { at: Date.now(), book: j.book };
      }
    } catch { /* fallback below */ }
    if (!snap) {
      try {
        const pr = await phoenixApi("/v1/view/market/" + encodeURIComponent(key), {}, 1800);
        if (pr.ok) {
          const pj = await pr.json();
          const b = pj?.market?.l2Orderbook;
          if (b && (Array.isArray(b.asks) || Array.isArray(b.bids))) {
            snap = { at: Date.now(), book: { asks: b.asks || [], bids: b.bids || [] } };
          }
        }
      } catch { /* fallback to mark */ }
    }
    if (snap) {
      bookTouchCache.set(key, snap);
      if (bookTouchCache.size > 150) bookTouchCache.delete(bookTouchCache.keys().next().value);
    }
    return snap;
  })().finally(() => { bookTouchInflight.delete(key); });
  bookTouchInflight.set(key, p);
  return p;
}

function walkBookTouch(snap, side, qty) {
  const levels = side === venue.Side.Bid ? snap?.book?.asks : snap?.book?.bids;
  if (!Array.isArray(levels) || !levels.length) return null;
  const topPx = Number(levels[0]?.[0]);
  if (!(topPx > 0)) return null;
  if (!(qty > 0)) return topPx;
  let left = qty;
  let worst = topPx;
  for (const lv of levels) {
    const p = Number(lv?.[0]);
    const s = Number(lv?.[1]);
    if (!(p > 0) || !(s > 0)) continue;
    worst = p;
    left -= s;
    if (left <= 1e-12) break;
  }
  return worst;
}

export function resolveFastTouchPrice({ cachedTouch, clientTouchPrice, mark }) {
  if (Number.isFinite(cachedTouch) && cachedTouch > 0) return cachedTouch;
  const clientPx = Number(clientTouchPrice);
  if (Number.isFinite(clientPx) && clientPx > 0) {
    if (!(Number.isFinite(mark) && mark > 0) || Math.abs(clientPx / mark - 1) < 0.08) {
      return clientPx;
    }
  }
  return null;
}

async function serverBookTouch(symbol, side, qty, opts = {}) {
  const key = String(symbol || "").toUpperCase();
  let snap = bookTouchCache.get(key);
  const age = snap ? Date.now() - snap.at : Infinity;
  if (snap && age < 5000) {
    if (age > 850) void refreshBookTouch(key);
    return walkBookTouch(snap, side, qty);
  }
  const fastClient = resolveFastTouchPrice({
    cachedTouch: null,
    clientTouchPrice: opts.clientTouchPrice,
    mark: opts.mark,
  });
  if (fastClient !== null) {
    void refreshBookTouch(key);
    return fastClient;
  }
  snap = (await refreshBookTouch(key)) || snap;
  return walkBookTouch(snap, side, qty);
}

/**
 * Anchors Market order price limits to executable top-of-book/VWAP touch (when wider than mark, e.g. weekend equities
 * or pre-IPO spreads) while clamping strictly inside Phoenix's on-chain `oracleDivergenceRadius` price band.
 */
function computeMarketPriceLimit({ market, side, mark, touchPrice, slip }) {
  if (!(Number.isFinite(mark) && mark > 0)) return null;
  const long = side === venue.Side.Bid;
  const rawBandBps = Number(market?.markPriceParameters?.oracleDivergenceRadius || 0);
  const maxBandFrac = rawBandBps > 0 ? Math.min(0.15, (rawBandBps * 0.94) / 10_000) : 0.047;
  const s = Math.min(0.05, Math.max(0.001, Number(slip) || 0.01));
  const touch = Number(touchPrice);
  if (long) {
    const boundedTouch = Number.isFinite(touch) && touch > mark ? Math.min(mark * (1 + maxBandFrac * 0.85), touch) : mark;
    return Math.min(mark * (1 + maxBandFrac), boundedTouch * (1 + s));
  }
  const boundedTouch = Number.isFinite(touch) && touch > 0 && touch < mark ? Math.max(mark * (1 - maxBandFrac * 0.85), touch) : mark;
  return Math.max(mark * (1 - maxBandFrac), boundedTouch * (1 - s));
}

/**
 * When a trader submits a Post-Only limit order (`tif === "post"`) and the book's opposite touch ticked by a hair
 * (<= 0.5%) into their price while signing, clamp 1 tick inside the opposite touch so the maker order rests cleanly
 * at top-of-book instead of rejecting with OrderPostOnlyCross.
 */
export function clampPostOnlyPrice({ price, side, bestTouch, tick }) {
  const p = Number(price);
  const touch = Number(bestTouch);
  if (!(p > 0) || !Number.isFinite(p)) return p;
  if (!(touch > 0) || !Number.isFinite(touch)) return p;
  const long = side === venue.Side.Bid;
  const t = Number(tick);
  const step = Number.isFinite(t) && t > 0 ? t : touch * 0.0001;
  if (long && p >= touch - 1e-12 && p <= touch * 1.005) {
    const safe = Math.max(step, touch - step);
    return Number.isFinite(t) && t > 0 ? snapToTick(safe, t) : safe;
  }
  if (!long && p <= touch + 1e-12 && p >= touch * 0.995) {
    const safe = touch + step;
    return Number.isFinite(t) && t > 0 ? snapToTick(safe, t) : safe;
  }
  return p;
}

/**
 * Cancel instructions for the exits currently attached to a position.
 * Reads the trader's conditional-order collection directly from our own Agave node first (<1ms, zero Phoenix HTTP);
 * falls back to phoenixApi only if chain decoding fails.
 */
async function cancelExitsIxs(authority, positionAuthority, symbol, sub) {
  const ids = new Set();
  let fromChain = false;
  try {
    await venueReady();
    const market = client.exchange.market(symbol);
    if (market && Number.isInteger(market.assetId)) {
      const trader = await client.pda.getTraderAddress({ authority, traderPdaIndex: 0, subaccountIndex: sub });
      const collAddr = await client.pda.getConditionalOrdersAddress({ traderAccount: trader });
      const info = await rpcCall("getAccountInfo", [String(collAddr), { encoding: "base64", commitment: "confirmed" }]);
      if (!info?.value) {
        fromChain = true;
      } else {
        const decoded = venue.decodeConditionalOrderCollection(new Uint8Array(Buffer.from(info.value.data[0], "base64")));
        const orders = decoded?.orders || [];
        for (let idx = 0; idx < orders.length; idx++) {
          const o = orders[idx];
          if (!o || Number(o.assetId) !== market.assetId) continue;
          const activeGreater = o.greaterTriggerOrder?.isActive && String(o.greaterTriggerOrder.triggerPrice || "0") !== "0";
          const activeLess = o.lessTriggerOrder?.isActive && String(o.lessTriggerOrder.triggerPrice || "0") !== "0";
          if (activeGreater || activeLess) ids.add(idx);
        }
        fromChain = true;
      }
    }
  } catch { /* fallback below */ }
  if (!fromChain) {
    const state = await phoenixApi("/v1/trader/state/" + authority + "?traderPdaIndex=0", {}, 6000).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const acct = (state?.snapshot?.subaccounts || []).find((x) => x.subaccountIndex === sub);
    const pos = (acct?.positions || []).find((p) => p.symbol === symbol);
    if (!pos) return [];
    for (const t of [...(pos.conditionalTakeProfitTriggers || []), ...(pos.conditionalStopLossTriggers || [])]) {
      if (t.status && !/active|pending|open/i.test(t.status)) continue;
      const raw = String(t.conditionalTakeProfitId ?? t.conditionalStopLossId ?? "");
      const idx = Number(raw.split(/[:\-_/]/)[0]);
      if (Number.isInteger(idx) && idx >= 0) ids.add(idx);
    }
  }
  const out = [];
  for (const idx of [...ids].slice(0, 6)) {
    out.push(await venue.buildCancelConditionalOrder({ authority, positionAuthority, symbol, conditionalOrderIndex: idx, disableFirst: true, disableSecond: true }, client.ixs, 0, sub));
  }
  return out;
}

/** Make sure the trader can hold conditional orders (TP/SL, stops); returns the create ix if missing. */
const conditionalReady = new Map();
async function conditionalAccountIx(authority, positionAuthority, payer, sub = 0) {
  const key = authority + ":" + sub;
  if (Date.now() - (conditionalReady.get(key) || 0) < 600_000) return null;
  const trader = await client.pda.getTraderAddress({ authority, traderPdaIndex: 0, subaccountIndex: sub });
  const address = await client.pda.getConditionalOrdersAddress({ traderAccount: trader });
  const info = await rpcCall("getAccountInfo", [String(address), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]).catch(() => null);
  if (info?.value) { conditionalReady.set(key, Date.now()); return null; }
  return client.ixs.buildCreateConditionalOrdersAccount({ authority, positionAuthority, payer, traderPdaIndex: 0, traderSubaccountIndex: sub });
}

function sideOf(name) {
  return /^(short|ask|sell)$/i.test(String(name || "").trim()) ? venue.Side.Ask : venue.Side.Bid;
}

function snapToTick(price, tick) {
  const p = Number(price);
  const t = Number(tick);
  if (!(p > 0) || !Number.isFinite(p)) return p;
  if (!(t > 0) || !Number.isFinite(t)) return p;
  const inv = Math.round(1 / t);
  if (inv > 0 && Math.abs(1 / inv - t) < t * 1e-9) {
    return Math.round(p * inv) / inv;
  }
  return Number((Math.round(p / t) * t).toFixed(10));
}

function usdTickOfMarket(m) {
  if (!m) return 0;
  const rawTick = Number(m.tickSize ?? m.tickSizeInQuoteLotsPerBaseLot ?? 0);
  const dec = Number(m.baseLotsDecimals);
  if (Number.isFinite(rawTick) && rawTick > 0 && Number.isFinite(dec)) {
    const usdTick = (rawTick * 10 ** dec) / 1_000_000;
    return Number.isFinite(usdTick) && usdTick > 0 ? Number(usdTick.toPrecision(12)) : 0;
  }
  const direct = Number(m.tick ?? 0);
  return Number.isFinite(direct) && direct > 0 ? direct : 0;
}

function marketTickOf(symbol) {
  try {
    return usdTickOfMarket(client.exchange.market(symbol));
  } catch {
    return 0;
  }
}

function priceStr(symbol, price) {
  const tick = marketTickOf(symbol);
  const snapped = tick > 0 ? snapToTick(price, tick) : Number(price);
  return units(snapped > 0 ? snapped : price);
}

async function minLotFailure(symbol) {
  const dec = await lotDecimals(symbol);
  const minQty = Number.isFinite(dec) ? units(10 ** -dec) + " " + symbol : "1 lot";
  return { ok: false, message: "Minimum order size for " + symbol + " is " + minQty + "." };
}

async function buildSafeLimitPacket(active, { symbol, side, price, qty, flags }) {
  try {
    return await active.orderPackets.buildLimitOrderPacket({
      symbol,
      side,
      priceUsd: priceStr(symbol, price),
      baseUnits: units(qty),
      ...(flags !== undefined ? { orderFlags: flags } : {}),
    });
  } catch {
    return null;
  }
}

async function buildSafeMarketPacket(active, { symbol, side, qty, limit, flags }) {
  try {
    return await active.orderPackets.buildMarketOrderPacket({
      symbol,
      side,
      baseUnits: units(qty),
      minBaseUnitsToFill: 0,
      priceLimitUsd: limit == null ? null : typeof limit === "string" ? limit : priceStr(symbol, limit),
      ...(flags !== undefined ? { orderFlags: flags } : {}),
    });
  } catch {
    return null;
  }
}

async function ticks(symbol, side, price) {
  const packet = await buildSafeLimitPacket(client, { symbol, side, price, qty: 1 });
  if (!packet) {
    const fallback = await client.orderPackets.buildLimitOrderPacket({
      symbol, side, priceUsd: String(price), baseUnits: "1",
    });
    return fallback.priceInTicks;
  }
  return packet.priceInTicks;
}

/** Stops must fill when price gaps, so they get room; take-profits can be tighter. */
const STOP_SLIP_BPS = Number(process.env.STOP_SLIPPAGE_BPS || 500);
const TP_SLIP_BPS = Number(process.env.TP_SLIPPAGE_BPS || 200);
function trigger(direction, tradeSide, priceTicks, slippageBps = STOP_SLIP_BPS) {
  return {
    triggerDirection: direction,
    tradeSide,
    orderKind: venue.StopLossOrderKind.IOC,
    triggerPrice: priceTicks,
    slippageBps,
  };
}

/** A quantity as a plain decimal string ("0.0000001", never "1e-7"). */
function units(n) {
  return Number(n).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 12 });
}

/** Take-profit and stop-loss must sit on the right side of where the position starts. */
function exitProblem(long, ref, tp, sl) {
  if (!(ref > 0)) return null;
  if (tp > 0 && (long ? tp <= ref : tp >= ref)) return long ? "Take-profit must be above the entry price for a long." : "Take-profit must be below the entry price for a short.";
  if (sl > 0 && (long ? sl >= ref : sl <= ref)) return long ? "Stop-loss must be below the entry price for a long." : "Stop-loss must be above the entry price for a short.";
  return null;
}

/** Position triggers for an entry side: TP and SL close it on the other side. */
async function exitTriggers(symbol, side, tp, sl) {
  const exit = side === venue.Side.Bid ? venue.Side.Ask : venue.Side.Bid;
  const long = side === venue.Side.Bid;
  const tpT = tp > 0 ? trigger(long ? venue.Direction.GreaterThan : venue.Direction.LessThan, exit, await ticks(symbol, exit, tp), TP_SLIP_BPS) : null;
  const slT = sl > 0 ? trigger(long ? venue.Direction.LessThan : venue.Direction.GreaterThan, exit, await ticks(symbol, exit, sl), STOP_SLIP_BPS) : null;
  return long ? { greater: tpT, less: slT } : { greater: slT, less: tpT };
}

/**
 * A key that is handed an account (one-click, the maker) may place and cancel orders there and nothing else.
 * Phoenix lets such a key also swap the account's collateral through a venue of its choosing unless the account says
 * no; this is the instruction that says no. `set: false` is the one that turns swaps off: on mainnet the account
 * read back with the opt-out on after it and off after `set: true` (scripts/sim-handed-account.mjs, 18 Nov 2026).
 */
function swapOffIx(authority, sub) {
  return venue.buildUpdateTraderPreferenceBits({ traderWallet: authority, traderPdaIndex: 0, traderSubaccountIndex: sub, toggles: [{ target: venue.TraderPreferenceToggleTarget.PositionAuthoritySwap, set: false }] });
}

/**
 * Isolated liquidation price estimate computed locally from exchange risk parameters (zero Phoenix HTTP calls).
 * Matches features/perps/model/liq.ts: maintenance = (maintenanceBps / 10_000) / maxLeverage.
 */
function isolatedLiquidation(long, entry, qty, marginUsd, market) {
  if (!(entry > 0) || !(qty > 0) || !(marginUsd > 0)) return null;
  const maxLev = Number(market?.leverageTiers?.[0]?.maxLeverage || 1);
  const maintBps = Number(market?.riskFactors?.maintenanceBps || 5000);
  const mm = (maintBps / 10_000) / Math.max(1, maxLev);
  const s = long ? qty : -qty;
  const denom = s > 0 ? s * (1 - mm) : s * (1 + mm);
  if (!denom) return null;
  const px = (s * entry - marginUsd) / denom;
  return Number.isFinite(px) && px > 0 ? px : null;
}

/**
 * Choose an isolated subaccount (1..100) from decoded on-chain subaccounts, matching Phoenix's allocator:
 *   1. existing isolated subaccount already holding a position in `assetId`
 *   2. existing empty isolated subaccount owned by `authority` (not maker subaccount)
 *   3. first unregistered subaccount index (not maker subaccount) -> needsRegistration: true
 */
function pickIsolatedSlot(rows, assetId, authority, makerSub = 97) {
  let firstEmpty = null;
  let firstUnregistered = null;
  for (const row of rows) {
    if (!row || row.sub < 1) continue;
    if (!row.exists) {
      if (row.sub !== makerSub && firstUnregistered === null) firstUnregistered = row.sub;
      continue;
    }
    if (row.maxPositions !== 1) continue;
    if (row.assetIds.includes(assetId)) return { sub: row.sub, needsRegistration: false, existing: true };
    if (row.assetIds.length === 0 && row.sub !== makerSub && row.positionAuthority === authority && firstEmpty === null) {
      firstEmpty = row.sub;
    }
  }
  if (firstEmpty !== null) return { sub: firstEmpty, needsRegistration: false, existing: false };
  if (firstUnregistered !== null) return { sub: firstUnregistered, needsRegistration: true, existing: false };
  return null;
}

/** Read subaccounts 1..100 in a single getMultipleAccounts call on our own Agave node and allocate an isolated slot. */
const isoSlotCache = new Map();
async function allocateIsolatedSubaccountOnChain(authority, assetId) {
  const cacheKey = authority + ":" + assetId;
  const hit = isoSlotCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 1500 && !hit.slot.needsRegistration) return hit.slot;
  const maxSubs = Number(venue.MAX_SUBACCOUNTS || 100);
  const indices = Array.from({ length: maxSubs }, (_, i) => i + 1);
  const addresses = await Promise.all(indices.map((i) => venue.getPhoenixTraderSubaccountAddress({ authority, traderPdaIndex: 0, subaccountIndex: i })));
  const r = await rpcCall("getMultipleAccounts", [addresses.map(String), { encoding: "base64", commitment: "processed" }]);
  if (!Array.isArray(r?.value)) throw Object.assign(new Error("network"), { network: true });
  const rows = indices.map((sub, k) => {
    const a = r.value[k];
    if (!a) return { sub, exists: false, maxPositions: 0, assetIds: [], positionAuthority: "" };
    try {
      const t = venue.decodeTrader(new Uint8Array(Buffer.from(a.data[0], "base64")));
      const assetIds = (t.positions?.entries || [])
        .filter((e) => String(e.value?.baseLotPosition ?? "0") !== "0")
        .map((e) => Number(e.key));
      return { sub, exists: true, maxPositions: Number(t.maxPositions), assetIds, positionAuthority: String(t.positionAuthority || authority) };
    } catch {
      return { sub, exists: true, maxPositions: 0, assetIds: [], positionAuthority: "" };
    }
  });
  const makerSub = Math.max(1, Math.min(100, Number(process.env.MAKER_SUBACCOUNT || 97)));
  const slot = pickIsolatedSlot(rows, assetId, authority, makerSub);
  if (slot && !slot.needsRegistration) {
    if (isoSlotCache.size > 1000) isoSlotCache.clear();
    isoSlotCache.set(cacheKey, { at: Date.now(), slot });
  }
  return slot;
}

/** The wallet's subaccounts `indices` as the chain holds them (null where there is none). Throws when the chain cannot be read. */
async function subsOnChain(authority, indices, commitment = "confirmed") {
  await venueReady();
  const addresses = await Promise.all(indices.map((i) => venue.getPhoenixTraderSubaccountAddress({ authority, traderPdaIndex: 0, subaccountIndex: i })));
  // the node takes 100 addresses a call
  const got = [];
  for (let at = 0; at < addresses.length; at += 100) {
    const r = await rpcCall("getMultipleAccounts", [addresses.slice(at, at + 100).map(String), { encoding: "base64", commitment }]);
    if (!Array.isArray(r?.value)) throw new Error("network");
    got.push(...r.value);
  }
  return indices.map((sub, k) => {
    const a = got[k];
    if (!a) return null;
    const t = venue.decodeTrader(new Uint8Array(Buffer.from(a.data[0], "base64")));
    const held = (t.positions?.entries || []).filter((e) => String(e.value.baseLotPosition) !== "0");
    return { sub, address: String(addresses[k]), collateralUsd: Number(t.state?.quoteLotCollateral ?? 0) / 1e6, positionAuthority: String(t.positionAuthority), swapOff: !!t.disablePositionAuthoritySwap, positions: held.length, entries: (t.positions?.entries || []).length };
  });
}

const REGISTER_PROGRAM = process.env.PHOENIX_REGISTER_PROGRAM_ID || "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";

/** Phoenix's registration instructions, safe for our sponsor to pay for: its program only, the sponsor once, as payer. */
export function sponsoredRegisterSafe(instructions, payer, program = REGISTER_PROGRAM) {
  if (!Array.isArray(instructions) || !instructions.length || instructions.length > 2) return false;
  let seen = 0;
  for (const ix of instructions) {
    if (String(ix?.programAddress || ix?.programId || "") !== program) return false;
    for (const k of ix?.accounts || ix?.keys || []) {
      const pk = String(k?.address || k?.pubkey || "");
      if (pk !== payer) continue;
      seen += 1;
      if (!(k.isSigner && k.isWritable)) return false;
    }
  }
  return seen === 1;
}

/**
 * Opening the Margin account with the trader's own SOL through a one-off payer key their browser holds (owner, 30 Nov
 * 2026: "users paying it themselves is the norm; make it easy for first-time users"). Phantom adds Lighthouse
 * instructions to whatever the wallet signs, and Phoenix refuses a registration that carries them. With another key
 * as `txFeePayer` the wallet signs nothing in the registration: Phoenix's build makes that key the only signer besides
 * its own onboarder (checked against perp-api.phoenix.trade, 30 Nov 2026, with throwaway keys; send-register-ixs took
 * that shape and stopped only at the unfunded payer's AccountNotFound). So the wallet sends a plain transfer to the
 * payer key (a guard may annotate that freely), the payer key pays the rent and signs, and the registration leaves it
 * at exactly zero: the rent (5,360-byte trader account, 27,879,040 lamports on 30 Nov 2026), the base fee for its two
 * signatures and a priority fee that takes up any small remainder. A payer left between zero and rent exemption would
 * fail the transaction, which is why the amount is exact. More than a little extra goes back to the wallet first.
 */
/** the trader account's size: 240 bytes and 40 a position (32 positions: 1,520 bytes; 128: 5,360, seen on chain) */
export const traderBytes = (maxPositions) => 240 + 40 * (Number.isInteger(maxPositions) && maxPositions > 0 && maxPositions <= 1024 ? maxPositions : 128);
export const OPEN_CU = 200_000;
/** the priority fee the payer is funded for, and the most of a remainder it may take up instead of sending it back */
export const OPEN_PRIORITY = 40_000;
export const OPEN_PRIORITY_MAX = 400_000;
const traderRentCache = new Map();
async function traderRent(bytes) {
  const hit = traderRentCache.get(bytes);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.lamports;
  const n = Number(await rpcCall("getMinimumBalanceForRentExemption", [bytes]).catch(() => 0));
  if (n > 0) { traderRentCache.set(bytes, { at: Date.now(), lamports: n }); return n; }
  if (hit) return hit.lamports;
  throw new Error("Could not read the account rent. Try again in a moment.");
}

/**
 * What to do with the payer key's balance before it can open the account. `signers` is the registration's signature
 * count (the payer and Phoenix's onboarder). "fund": the wallet sends `lamports`; "trim": the payer sends `lamports`
 * back to the wallet (it pays the 5,000-lamport fee itself, which is counted); "open": register now with a priority
 * fee of `priority` lamports, which spends the payer to zero.
 */
export function payerPlan(balance, rent, signers = 2) {
  const bal = Math.max(0, Math.floor(Number(balance) || 0));
  const base = Math.max(0, Math.floor(rent)) + 5000 * Math.max(1, signers);
  const target = base + OPEN_PRIORITY;
  if (bal < base + OPEN_PRIORITY / 2) return { step: "fund", lamports: target - bal, target };
  const priority = bal - base;
  if (priority <= OPEN_PRIORITY_MAX) return { step: "open", priority, target };
  return { step: "trim", lamports: bal - target - 5000, target };
}

/** A compute price (micro-lamports a unit) that makes the priority fee exactly `priority` lamports at OPEN_CU units. */
export function openPrice(priority) {
  return Math.round((Math.max(0, Math.floor(priority)) * 1_000_000) / OPEN_CU);
}

/** Phoenix's registration for a payer key: its program only, the payer once and as payer, the wallet signing nothing. */
export function payerRegisterSafe(instructions, payer, authority, program = REGISTER_PROGRAM) {
  if (!sponsoredRegisterSafe(instructions, payer, program)) return false;
  return instructions.every((ix) => (ix?.accounts || ix?.keys || []).every((k) => String(k?.address || k?.pubkey || "") !== authority || !k.isSigner));
}

async function registerWithPayer(authority, payer) {
  const who = shortAuthority(authority);
  const [r, hash, payerBal] = await Promise.all([
    phoenixApi("/v1/exchange/build-register-ixs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ traderAuthority: authority, txFeePayer: payer }) }, 12000),
    finalizedBlockhash(),
    rpcCall("getBalance", [payer, { commitment: "confirmed" }]).then((x) => Number(x?.value || 0)),
  ]);
  if (r.status === 429) return { ok: false, code: "phoenix_busy", message: "Account opening is busy right now. Try again in a few seconds." };
  const builtText = await r.text().catch(() => "");
  let j = {};
  try { j = JSON.parse(builtText); } catch { j = {}; }
  if (!r.ok || !Array.isArray(j.instructions)) {
    const [recheck] = await subsOnChain(authority, [0], "processed").catch(() => [null]);
    if (recheck) return { ok: true, already: true, confirmed: true };
    const reason = phoenixRefusal(r.status, j, builtText);
    console.warn(`[register] Phoenix build-register-ixs (payer key) refused ${who}: ${reason}`);
    return { ok: false, code: "register-refused", reason, message: "Could not prepare the account opening. Try again in a moment." };
  }
  if (!payerRegisterSafe(j.instructions, payer, authority)) {
    console.warn(`[register] Phoenix's registration for ${who} with a payer key is not only its own instructions; not sent`);
    return { ok: false, code: "register-refused", message: "Phoenix's account opening came back in a form we do not send. Nothing was signed." };
  }
  const signers = new Set([payer, ...j.instructions.flatMap((ix) => (ix.accounts || ix.keys || []).filter((k) => k.isSigner).map((k) => String(k.address || k.pubkey)))]);
  const rent = await traderRent(traderBytes(j.maxPositions));
  const plan = payerPlan(payerBal, rent, signers.size);
  if (plan.step === "fund") {
    const wBal = await rpcCall("getBalance", [authority, { commitment: "confirmed" }]).then((x) => Number(x?.value || 0)).catch(() => Number.POSITIVE_INFINITY);
    // the wallet keeps about 0.001 SOL: an account left between zero and rent exemption fails the transfer
    if (wBal < plan.lamports + 1_000_000) {
      const have = Number.isFinite(wBal) ? (wBal / 1e9).toFixed(4) : "?";
      return { ok: false, code: "low-sol-register", message: `Opening your trading account needs about ${((plan.lamports + 1_000_000) / 1e9).toFixed(3)} SOL in your wallet (you have ${have} SOL).` };
    }
    const tx = new Transaction({ feePayer: new PublicKey(authority), recentBlockhash: await blockhash() });
    tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }));
    tx.add(SystemProgram.transfer({ fromPubkey: new PublicKey(authority), toPubkey: new PublicKey(payer), lamports: plan.lamports }));
    return { ok: true, code: "fund-payer", fundTx: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), lamports: plan.lamports, rent, payer };
  }
  if (plan.step === "trim") {
    const tx = new Transaction({ feePayer: new PublicKey(payer), recentBlockhash: await blockhash() });
    tx.add(SystemProgram.transfer({ fromPubkey: new PublicKey(payer), toPubkey: new PublicKey(authority), lamports: plan.lamports }));
    console.log(`[register] payer key for ${who} holds ${payerBal} lamports; ${plan.lamports} go back to the wallet before opening`);
    return { ok: true, code: "trim-payer", trimTx: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), lamports: plan.lamports, payer };
  }
  const tx = new Transaction({ feePayer: new PublicKey(payer), recentBlockhash: hash });
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: OPEN_CU }));
  tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: openPrice(plan.priority) }));
  for (const ix of j.instructions) tx.add(toIx(ix));
  return { ok: true, tx: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), payer, needsCosign: true };
}

/**
 * The wallet's main trader account read raw (owner, 29 Nov 2026: Phoenix refused a registration as if the account
 * existed, while subsOnChain, which decodes, said there was none): null when there is no account, else whether
 * it decodes. An account that is there but does not decode is still there; registering again only fails.
 */
async function sub0Raw(authority, commitment = "processed") {
  await venueReady();
  const address = String(await venue.getPhoenixTraderSubaccountAddress({ authority, traderPdaIndex: 0, subaccountIndex: 0 }));
  const r = await rpcCall("getAccountInfo", [address, { encoding: "base64", commitment }]);
  const v = r?.value;
  if (!v) return null;
  let decoded = true;
  try { venue.decodeTrader(new Uint8Array(Buffer.from(v.data[0], "base64"))); } catch { decoded = false; }
  return { address, decoded, owner: v.owner, size: Buffer.from(v.data[0], "base64").length };
}

async function waitForSub0Confirmed(authority, maxMs = 6000) {
  const t0 = Date.now();
  const delays = [0, 120, 220, 350, 500, 700, 900, 1200, 1500];
  for (let i = 0; Date.now() - t0 < maxMs; i++) {
    const wait = delays[Math.min(i, delays.length - 1)];
    if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
    const [sub0] = await subsOnChain(authority, [0], "confirmed").catch(() => [null]);
    if (sub0) return true;
  }
  return false;
}

// The shared mainnet table published by Phoenix. Its entries are resolved from chain before compiling.
const phoenixTable = new PublicKey("9s9wVKWUxsawPPEHwKaTuK7SKnfLSrxDRyVdRshuwwsi");
async function packFunded(authority, delegate, instructions, speed, sponsor = null) {
  const ixs = instructions.map(toIx);
  if (ixs.some(ix => ix.keys.some(k => k.isSigner && ![authority, delegate].includes(k.pubkey.toBase58()))))
    throw new Error("Unexpected signer in Phoenix instructions");
  const useSponsor = sponsor && isRelaySponsorSafe(ixs, sponsor.publicKey) ? sponsor : null;
  const payerKey = useSponsor ? useSponsor.publicKey : new PublicKey(authority);
  const [hash, alts, price] = await Promise.all([
    blockhash(), cachedPhoenixAlts(),
    priorityFee([...new Set(ixs.flatMap(ix => ix.keys.filter(k => k.isWritable).map(k => k.pubkey.toBase58())))], speed),
  ]);
  const message = new TransactionMessage({ payerKey, recentBlockhash: hash, instructions: [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: Math.min(price, 280_000) }), ...ixs,
  ] }).compileToV0Message(alts);
  const vtx = new VersionedTransaction(message);
  let wire;
  try { wire = vtx.serialize(); } catch { /* oversized */ }
  if (!wire || wire.length > 1232) return { ok: false, message: "This deposit and order exceed the transaction size limit. Use a separate deposit." };
  const simTx = Buffer.from(wire).toString("base64");
  const sim = await rpcCall("simulateTransaction", [simTx, { encoding: "base64", commitment: "processed", sigVerify: false, replaceRecentBlockhash: true }]);
  if (!sim?.value || sim.value.err !== null) {
    const logs = sim?.value?.logs || [];
    if (isFlightFeeFailure(logs)) {
      const e = new Error(reasonOf(sim.value.err, logs));
      e.simulated = true;
      e.flightFee = true;
      e.logs = logs;
      throw e;
    }
    const message = sim?.value?.err ? reasonOf(sim.value.err, logs) : "Could not verify the combined transaction. Try again.";
    const missingAcct = isMissingTraderAccount(logs, message);
    const shortfall = !missingAcct && sim?.value?.err ? parseLamportShortfall(sim.value.err, logs) : null;
    return {
      ok: false,
      ...(missingAcct ? { code: "account" } : shortfall ? { code: "low-sol", haveLamports: shortfall.haveLamports, needLamports: shortfall.needLamports } : {}),
      message,
    };
  }
  if (useSponsor) {
    vtx.sign([useSponsor]);
    sponsorRecord(authority, SPONSOR_EST_GAS);
  }
  const tx = Buffer.from(vtx.serialize()).toString("base64");
  return {
    ok: true,
    tx,
    funded: true,
    ...(useSponsor ? { sponsored: true, sponsor: useSponsor.publicKey.toBase58() } : {}),
  };
}

async function registeredCollateral() {
  const rows = client.exchange.spotCollaterals();
  return rows.length ? rows : (await client.api.collateral().getAssets()).assets;
}

const SOL_MINT_ADDR = "So11111111111111111111111111111111111111112";
const USDC_MINT_ADDR = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function matchesCollateralAsset(x, requested) {
  if (!x || !requested) return false;
  const req = String(requested);
  if ((x.spot?.mint || x.symbol) === req || x.symbol === req) return true;
  if ((req === "SOL" || req === SOL_MINT_ADDR) && x.symbol === "SOL") return true;
  if ((req === "USDC" || req === USDC_MINT_ADDR) && x.symbol === "USDC") return true;
  return false;
}

/**
 * When a trader submits a wallet-signed cross order (`sub === 0` and `!positionAuthority`),
 * if subaccount 0 on chain still delegates `positionAuthority` to an old/paused/low-SOL 1-click key,
 * prepending `DelegateTrader(..., newPositionAuthority: authority)` reclaims authority in the same TX.
 */
function needsAuthorityReclaim(sub, positionAuthority, onChainPositionAuthority, authority) {
  return sub === 0 && !positionAuthority && Boolean(onChainPositionAuthority) && onChainPositionAuthority !== authority;
}

async function fundingInstructions(authority, funding) {
  const rawAtoms = funding?.atoms ?? funding?.amountUnits;
  const rawAsset = funding?.asset ?? funding?.mint;
  if (!/^[1-9][0-9]{0,19}$/.test(String(rawAtoms)) || typeof rawAtoms !== "string") throw new Error("Invalid collateral amount.");
  const amount = BigInt(rawAtoms);
  if (amount > 0xffffffffffffffffn) throw new Error("Collateral amount exceeds the token limit.");
  const assets = await registeredCollateral();
  const asset = assets.find(x => matchesCollateralAsset(x, rawAsset) && (!x.spot ? x.symbol === "USDC" : x.spot.isActive));
  if (!asset) throw new Error("Phoenix is not accepting that collateral.");
  if (asset.symbol === "USDC" && !asset.spot) {
    const [c0] = await subsOnChain(authority, [0]);
    if (!c0) {
      const err = new Error("Open your Phoenix account before funding an order.");
      err.code = "account";
      throw err;
    }
    return (await venue.buildDepositFlow({ authority, amount }, ixClient())).instructions;
  }
  const native = asset.symbol === "SOL" && !asset.spot.mint;
  const flow = native ? await venue.buildNativeSolDepositFlow({ authority, lamports: amount }, ixClient())
    : await venue.buildSpotDepositFlow({ authority, mint: asset.spot.mint, amount }, ixClient());
  const addresses = [flow.traderAccount, native ? authority : flow.custodyTokenAccount];
  const accounts = (await rpcCall("getMultipleAccounts", [addresses, { encoding: "base64", commitment: "confirmed" }])).value;
  if (!accounts[0]) {
    const err = new Error("Open your Phoenix account before funding an order.");
    err.code = "account";
    throw err;
  }
  const data = Buffer.from(accounts[0].data[0], "base64");
  const row = venue.decodeTrader(data).spotCollaterals.find(x => Number(x.assetIndex) === asset.assetIndex);
  const balance = BigInt(row?.balance ?? 0);
  let delta;
  if (native) {
    if (BigInt(accounts[1]?.lamports ?? 0) < amount + SOL_FEE_RESERVE) throw new Error("Keep 0.002 SOL in your wallet for fees.");
    const rent = await rpcCall("getMinimumBalanceForRentExemption", [data.length]);
    delta = BigInt(accounts[0].lamports) - BigInt(rent) - balance;
  } else {
    const held = accounts[1] ? Buffer.from(accounts[1].data[0], "base64").readBigUInt64LE(64) : 0n;
    delta = held - balance;
  }
  if (venue.attributedSpotDeposit({ metadata: asset.spot, traderBalance: balance, traderMaxBalance: row?.maxPerTraderBalanceOverride > asset.spot.maxPerTraderBalance ? row.maxPerTraderBalanceOverride : asset.spot.maxPerTraderBalance, traderSyncDelta: delta, depositAmount: amount }) !== amount)
    throw new Error("Phoenix cannot credit this entire amount under the current collateral limits.");
  return flow.instructions;
}

/**
 * Hands a registration transaction (signed by its fee payer) to Phoenix, which adds its onboarder's signature and
 * sends it. Transient refusals are retried; an account that turns out to be there already counts as success.
 */
async function submitRegister(authority, signed, txFeePayer) {
  const sendReg = () => phoenixApi("/v1/exchange/send-register-ixs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ traderAuthority: authority, txFeePayer, transaction: signed }),
  }, 15000);
  let r = await sendReg();
  let rawSendText = await r.text().catch(() => "");
  let j = {};
  try { j = JSON.parse(rawSendText); } catch { j = {}; }
  for (const backoffMs of [450, 900, 1600]) {
    if (r.ok || !isTransientRegisterError(r.status, j?.error, j?.message)) break;
    const [alreadyThere] = await subsOnChain(authority, [0], "processed").catch(() => [null]);
    if (alreadyThere) {
      const confirmed = await waitForSub0Confirmed(authority, 4000);
      return { ok: true, already: true, confirmed };
    }
    await new Promise((ok) => setTimeout(ok, backoffMs));
    r = await sendReg();
    rawSendText = await r.text().catch(() => "");
    try { j = JSON.parse(rawSendText); } catch { j = {}; }
  }
  if (!r.ok) {
    const landed = await waitForSub0Confirmed(authority, 1800);
    if (landed) return { ok: true, already: true, confirmed: true };
    const [proc] = await subsOnChain(authority, [0], "processed").catch(() => [null]);
    if (proc) {
      const confirmed = await waitForSub0Confirmed(authority, 4000);
      return { ok: true, already: true, confirmed };
    }
    const reason = phoenixRefusal(r.status, j, rawSendText);
    // what the signed transaction holds, by program, so a wallet's own inserted instructions show in the log; and
    // whether the trader account is there at all (read raw: one that cannot be decoded still exists)
    let shape = "?";
    try { shape = Transaction.from(Buffer.from(signed, "base64")).instructions.map((ix) => ix.programId.toBase58().slice(0, 6)).join(","); } catch { /* not a legacy transaction */ }
    const raw = await sub0Raw(authority).catch(() => null);
    console.warn(`[register] Phoenix send-register-ixs refused ${shortAuthority(authority)}: ${reason}; payer: ${txFeePayer === authority ? "wallet" : "sponsor"}; signed programs: ${shape}; trader account: ${raw ? (raw.decoded ? "open" : "there, not readable") : "none"}`);
    // Phoenix says the account already exists (register_trader not expected): when it is there, the trader can go on
    if (j?.error === "unexpected_register_trader_instruction" && raw) return { ok: true, already: true, confirmed: true };
    if (j?.error === "unexpected_register_trader_instruction") {
      return { ok: false, code: "register-refused", reason, message: "Phoenix refused the Margin account opening as it was signed. Your wallet may have added its own checks to it." };
    }
    if (j?.error === "unexpected_register_transaction_instruction") {
      return { ok: false, reason, message: "Your wallet modified the registration transaction. Try again or disable wallet transaction guards." };
    }
    if (j?.error === "missing_required_signer_signature" || /signature/i.test(String(j?.error || ""))) {
      return { ok: false, reason, message: "Wallet signature was incomplete. Please approve once more." };
    }
    if (/AccountNotFound|InsufficientFunds|insufficient lamports/i.test(String(j?.message || ""))) {
      return { ok: false, code: "low-sol-register", reason, message: "Activating your Margin account needs ~0.029 SOL in your wallet for refundable account rent." };
    }
    return { ok: false, code: "register-refused", reason, message: "Margin account activation could not be completed just now. Please press once more." };
  }
  const confirmed = await waitForSub0Confirmed(authority, 6500);
  return { ok: true, signature: j.signature || j.txSignature || null, confirmed };
}

/** USDC atoms in `owner`'s USDC token account; 0 when it has none, null when the read failed. */
async function walletUsdcAtoms(owner) {
  try {
    const r = await rpcCall("getTokenAccountBalance", [ataOf(owner).toBase58(), { commitment: "confirmed" }]);
    return BigInt(String(r?.value?.amount ?? "0"));
  } catch (e) {
    if (/could not find account|Invalid param/i.test(String(e?.message || ""))) return 0n;
    return null;
  }
}

/** The sponsor's USDC token account, created once (by the sponsor) so repayments have somewhere to land. */
let sponsorAtaReady = false;
async function ensureSponsorUsdcAta() {
  if (sponsorAtaReady) return true;
  const ata = ataOf(sponsorKp.publicKey).toBase58();
  const info = await rpcCall("getAccountInfo", [ata, { encoding: "base64", commitment: "confirmed" }]).catch(() => undefined);
  if (info === undefined) return false;
  if (info?.value) { sponsorAtaReady = true; return true; }
  const tx = new Transaction({ feePayer: sponsorKp.publicKey, recentBlockhash: await blockhash() });
  tx.add(createAtaIdempotentIx(sponsorKp.publicKey, sponsorKp.publicKey));
  tx.sign(sponsorKp);
  await rpcCall("sendTransaction", [tx.serialize().toString("base64"), { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }]);
  for (let i = 0; i < 12; i++) {
    await new Promise((ok) => setTimeout(ok, 600));
    const again = await rpcCall("getAccountInfo", [ata, { encoding: "base64", commitment: "confirmed" }]).catch(() => null);
    if (again?.value) { sponsorAtaReady = true; return true; }
  }
  return false;
}

/**
 * Opens the trader's Margin account on the sponsor's SOL: the wallet signs nothing. Only for a wallet holding enough
 * USDC to pay it back, never twice for one wallet, at most RENT_SPONSOR_DAILY a day, and only when simulation shows it
 * costs the sponsor no more than RENT_SPONSOR_MAX_LAMPORTS. Anything else returns null and the wallet pays as before.
 */
async function trySponsoredRegister(authority) {
  if (!sponsorKp || RENT_SPONSOR_DAILY <= 0 || process.env.ET_STANDBY === "1") return null;
  if (!rentLedger.canSponsor(authority, RENT_SPONSOR_DAILY) || rentInflight.has(authority)) return null;
  rentInflight.add(authority);
  try {
    return await sponsoredRegisterOnce(authority);
  } finally {
    rentInflight.delete(authority);
  }
}
const rentInflight = new Set();

async function sponsoredRegisterOnce(authority) {
  const sponsor = sponsorKp.publicKey.toBase58();
  const [sBal, solUsd, usdc] = await Promise.all([refreshSponsorBalance(), serverMark("SOL"), walletUsdcAtoms(authority)]);
  if (!(sBal >= SPONSOR_MIN_BAL + RENT_SPONSOR_MAX_LAMPORTS) || !(solUsd > 0) || usdc == null) return null;
  const estimate = BigInt(repayAtoms(REGISTER_MIN_LAMPORTS + 500_000, solUsd));
  if (usdc < estimate + 1_000_000n) return null;
  if (!(await ensureSponsorUsdcAta().catch(() => false))) return null;

  const [r, regHash, regFee] = await Promise.all([
    phoenixApi("/v1/exchange/build-register-ixs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ traderAuthority: authority, txFeePayer: sponsor }),
    }, 15000),
    finalizedBlockhash(),
    priorityFee([PHOENIX_PROGRAM], "fast").catch(() => 150_000),
  ]);
  if (!r.ok) return null;
  const j = await r.json().catch(() => ({}));
  if (!Array.isArray(j.instructions) || !j.instructions.length) return null;
  const ixs = j.instructions.map(toIx);
  // the wallet must not be asked to sign (that is the point), and nobody but the sponsor and Phoenix's onboarder may
  const onboarder = typeof j.traderOnboarder === "string" ? j.traderOnboarder : null;
  const strangers = ixs.flatMap((ix) => ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())).filter((k) => k !== sponsor && k !== onboarder);
  if (strangers.length) {
    console.warn(`[rent] sponsored registration for ${shortAuthority(authority)} asked for other signers (${strangers.map(shortAuthority).join(",")}); wallet pays instead`);
    return null;
  }

  const build = () => {
    const tx = new Transaction({ feePayer: sponsorKp.publicKey, recentBlockhash: regHash });
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 160_000 }));
    tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: Math.max(150_000, Math.min(800_000, Number(regFee) || 150_000)) }));
    for (const ix of ixs) tx.add(ix);
    return tx;
  };
  // what it costs the sponsor, read from a simulation: rent of every account it creates plus the fee
  const probe = build().serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  const [pre, sim] = await Promise.all([
    rpcCall("getBalance", [sponsor, { commitment: "processed" }]).then((x) => Number(x?.value || 0)),
    rpcCall("simulateTransaction", [probe, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "processed", accounts: { encoding: "base64", addresses: [sponsor] } }]).then((x) => x?.value),
  ]);
  const post = Number(sim?.accounts?.[0]?.lamports);
  const cost = Number.isFinite(post) && pre > 0 ? pre - post : NaN;
  if (sim?.err || !(cost > 0) || cost > RENT_SPONSOR_MAX_LAMPORTS) {
    console.warn(`[rent] sponsored registration for ${shortAuthority(authority)} not sent: ${sim?.err ? "simulation failed " + JSON.stringify(sim.err).slice(0, 120) : "cost " + cost + " lamports"}`);
    return null;
  }

  const tx = build();
  tx.partialSign(sponsorKp);
  const signed = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  const res = await submitRegister(authority, signed, sponsor);
  if (!res.ok) return null;
  const atoms = repayAtoms(cost, solUsd);
  rentLedger.recordSponsored(authority, cost, atoms, res.signature || null);
  void refreshSponsorBalance();
  console.log(`[rent] sponsored Margin account for ${shortAuthority(authority)}: ${cost} lamports, repaid as ${(atoms / 1e6).toFixed(2)} USDC on the first deposit`);
  return { ...res, ok: true, already: true, sponsored: true, rentRepayUsdc: atoms / 1e6 };
}

/** Has `authority` already paid the sponsor back? Looks at the latest transfers into the sponsor's USDC account. */
async function rentRepaidOnChain(authority, minAtoms) {
  const ata = ataOf(sponsorKp.publicKey).toBase58();
  const sigs = await rpcCall("getSignaturesForAddress", [ata, { limit: 25, commitment: "confirmed" }]).catch(() => null);
  if (!Array.isArray(sigs)) return undefined;
  for (const s of sigs) {
    if (s?.err) continue;
    const t = await rpcCall("getTransaction", [s.signature, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]).catch(() => null);
    if (!t || t.meta?.err) continue;
    const keys = (t.transaction?.message?.accountKeys || []).map((k) => (typeof k === "string" ? { pubkey: k, signer: false } : k));
    if (!keys.some((k) => k.pubkey === authority && k.signer)) continue;
    const at = keys.findIndex((k) => k.pubkey === ata);
    const amt = (list) => BigInt(String((list || []).find((b) => b.accountIndex === at)?.uiTokenAmount?.amount ?? "0"));
    if (at >= 0 && amt(t.meta?.postTokenBalances) - amt(t.meta?.preTokenBalances) >= BigInt(minAtoms)) return s.signature;
  }
  return null;
}

/**
 * What the wallet still owes for a sponsored activation, as an instruction to add to a deposit it signs, or null.
 * A repayment built before is looked for on chain first, so a wallet is never charged twice.
 */
async function rentRepayFor(authority) {
  if (!sponsorKp) return null;
  const atoms = rentLedger.owedAtoms(authority);
  if (!(atoms > 0)) return null;
  const entry = rentLedger.get(authority);
  if (entry?.builtAt) {
    const paid = await rentRepaidOnChain(authority, atoms);
    if (paid) { rentLedger.markPaid(authority, paid); return null; }
    if (paid === undefined) return null;
  }
  return { atoms, ix: usdcTransferIx(authority, sponsorKp.publicKey, atoms) };
}

let solMargin = null;
async function build(body) {
  try {
    return await buildWith(body, client);
  } catch (e) {
    // Our builder fee must never block a trader's order or close (e.g. SOL-only collateral with $0 USDC).
    if (e?.simulated && e?.flightFee && directClient !== client) {
      await directVenueReady();
      return await buildWith(body, directClient);
    }
    throw e;
  }
}

async function buildWith(body, active) {
  await (active === client ? venueReady() : directVenueReady());
  const ixsClient = active.ixs;
  const kind = String(body.kind || "");
  const authority = String(body.authority || "");
  const symbol = String(body.symbol || "SOL").toUpperCase();
  if (!KEY.test(authority)) return { ok: false, message: "Connect a wallet first." };
  const positionAuthority = body.positionAuthority && KEY.test(body.positionAuthority) ? body.positionAuthority : undefined;
  const feePayer = body.feePayer && KEY.test(body.feePayer) ? body.feePayer : positionAuthority || authority;

  if (kind === "collateral-assets") {
    const rows = await registeredCollateral();
    return { ok: true, assets: JSON.parse(JSON.stringify(rows, (_k, v) => typeof v === "bigint" ? v.toString() : v)) };
  }
  if (kind === "usdc-deposit-parts") {
    const ixs = await fundingInstructions(authority, { asset: "USDC", atoms: body.atoms });
    return { ok: true, table: phoenixTable.toBase58(), instructions: ixs.map(toIx).map(ix => ({
      programId: ix.programId.toBase58(), accounts: ix.keys.map(k => ({ ...k, pubkey: k.pubkey.toBase58() })), data: ix.data.toString("base64"),
    })) };
  }
  if (body.funding !== undefined) {
    const isoUsdcOk = body.margin === "isolated" && (body.funding?.asset === "USDC" || body.funding?.asset === USDC_MINT_ADDR);
    if (!["market", "limit", "fund"].includes(kind) || body.reduceOnly || (body.margin === "isolated" && !isoUsdcOk) || Number(body.subaccount || 0) !== 0 || feePayer !== authority)
      return { ok: false, message: "Wallet funding is available for cross orders or USDC-funded isolated orders." };
    if (kind === "fund" && positionAuthority) return { ok: false, message: "A deposit needs your wallet." };
  }
  // what SOL posted as collateral counts for (features/perps/model/solcollateral.ts): the discount line, read from
  // Phoenix's global configuration and kept ten minutes (it changes when Phoenix governs it, not per trade)
  if (kind === "sol-margin") {
    if (!solMargin || Date.now() - solMargin.at > 600_000) {
      const meta = (await venue.fetchGlobalConfiguration({ client: ixClient() })).nativeSolSpotMetadata;
      solMargin = { at: Date.now(), minBps: Number(meta.minMarginDiscountBps), maxBps: Number(meta.maxMarginDiscountBps), maxGlobal: String(meta.maxGlobalBalance), active: !!meta.isActive };
    }
    return { ok: true, ...solMargin };
  }
  if (kind === "discount") {
    if (!referralCode) return { ok: false, message: "This step is not available." };
    await venueReady();
    const [permission, snapshot] = await Promise.all([
      client.api.invite().getReferralActivationPermission(),
      client.api.exchange().getSnapshot(),
    ]);
    const exchangeAccounts = await venue.referralActivationExchangeAccountsFromSnapshot(snapshot.exchange);
    const state = await venue.getReferralActivationTraderState({ traderAuthority: authority, exchangeAccounts, rpcUrl: lane });
    if (state.status === "activated") return { ok: true, already: true };
    const hash = await blockhash();
    const built = await venue.buildReferralActivationTransaction({
      referralCode,
      traderAuthority: authority,
      recentBlockhash: hash,
      permission,
      exchangeAccounts,
      includeRegisterTrader: state.status === "missing",
    });
    return {
      ok: true,
      tx: built.unsignedTransactionBase64,
      blockhash: built.requestFields.recent_blockhash,
      traderPdaIndex: built.requestFields.trader_pda_index,
      traderSubaccountIndex: built.requestFields.trader_subaccount_index,
    };
  }

  if (kind === "discount-submit") {
    if (!referralCode) return { ok: false, message: "This step is not available." };
    const signed = String(body.tx || "");
    if (signed.length < 32 || signed.length > 20000) return { ok: false, message: "The signature was not accepted." };
    const r = await phoenixApi("/v1/referral/activate-tx", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        referral_code: referralCode,
        trader_authority: authority,
        trader_pda_index: Number(body.traderPdaIndex ?? 0),
        trader_subaccount_index: Number(body.traderSubaccountIndex ?? 0),
        recent_blockhash: String(body.blockhash || ""),
        transaction: signed,
      }),
    }, 15000);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, message: "The discount was not activated." };
    return { ok: true, status: j.status || "submitted" };
  }

  // what is left on a one-off payer key goes back to the wallet (the account opened another way, or the trader gave up)
  if (kind === "payer-refund") {
    const payerKey = typeof body.payer === "string" && KEY.test(body.payer) && body.payer !== authority ? body.payer : null;
    if (!payerKey) return { ok: false, message: "Nothing to send back." };
    const bal = await rpcCall("getBalance", [payerKey, { commitment: "confirmed" }]).then((x) => Number(x?.value || 0));
    if (bal <= 5000) return { ok: true, empty: true };
    const tx = new Transaction({ feePayer: new PublicKey(payerKey), recentBlockhash: await blockhash() });
    tx.add(SystemProgram.transfer({ fromPubkey: new PublicKey(payerKey), toPubkey: new PublicKey(authority), lamports: bal - 5000 }));
    return { ok: true, refundTx: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), lamports: bal - 5000 };
  }

  if (kind === "register") {
    const [existing] = await subsOnChain(authority, [0], "processed").catch(() => [null]);
    if (existing) {
      await waitForSub0Confirmed(authority, 2000);
      return { ok: true, already: true, confirmed: true };
    }
    const raw = await sub0Raw(authority).catch(() => null);
    if (raw) {
      console.warn(`[register] ${shortAuthority(authority)} has a trader account that subsOnChain could not read (decoded=${raw.decoded}, ${raw.size} bytes, owner ${String(raw.owner).slice(0, 6)}); not registering again`);
      return { ok: true, already: true, confirmed: true };
    }
    // the sponsor opens it when it can (the wallet signs nothing, and pays it back from its first deposit)
    const sponsoredReg = await trySponsoredRegister(authority).catch((e) => {
      console.warn(`[rent] sponsored registration for ${shortAuthority(authority)} failed: ${String(e?.message || e).slice(0, 160)}`);
      return null;
    });
    if (sponsoredReg) return sponsoredReg;
    // else the trader's own SOL through a one-off payer key their page holds (owner, 30 Nov 2026), so the wallet signs a
    // plain transfer only, never the registration a wallet guard would change (Phantom's Lighthouse; Phoenix refuses it)
    if (body.payer != null) {
      const payerKey = typeof body.payer === "string" && KEY.test(body.payer) && body.payer !== authority ? body.payer : null;
      if (!payerKey) return { ok: false, message: "Could not prepare the account opening." };
      return registerWithPayer(authority, payerKey);
    }
    const wLamports = await walletLamportsCached(authority);
    const rentCheck = checkRegisterBalance(wLamports);
    if (!rentCheck.ok) return rentCheck;
    const [r, regHash, regFee] = await Promise.all([
      phoenixApi("/v1/exchange/build-register-ixs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ traderAuthority: authority, txFeePayer: authority }),
      }, 15000),
      finalizedBlockhash(),
      priorityFee([PHOENIX_PROGRAM], "fast").catch(() => 150_000),
    ]);
    if (r.status === 429) return { ok: false, code: "phoenix_busy", message: "Margin account activation is busy right now. Try again in a few seconds." };
    const rawBuildText = await r.text().catch(() => "");
    let j = {};
    try { j = JSON.parse(rawBuildText); } catch { j = {}; }
    if (!r.ok || !Array.isArray(j.instructions)) {
      const [recheck] = await subsOnChain(authority, [0], "processed").catch(() => [null]);
      if (recheck) return { ok: true, already: true, confirmed: true };
      const reason = phoenixRefusal(r.status, j, rawBuildText);
      console.warn(`[register] Phoenix build-register-ixs refused ${shortAuthority(authority)}: ${reason}`);
      return { ok: false, code: "register-refused", reason, message: "Could not prepare Margin account activation. Try again in a moment." };
    }
    const regTx = new Transaction({ feePayer: new PublicKey(authority), recentBlockhash: regHash });
    regTx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 160_000 }));
    regTx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: Math.max(150_000, Math.min(800_000, Number(regFee) || 150_000)) }));
    for (const ix of j.instructions) regTx.add(toIx(ix));
    const tx = regTx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
    return { ok: true, tx, needsCosign: true };
  }

  if (kind === "submit-account") {
    const signed = String(body.tx || "");
    if (signed.length < 32 || signed.length > 8000) return { ok: false, message: "Could not open an account." };
    if (body.payer != null && !(typeof body.payer === "string" && KEY.test(body.payer) && body.payer !== authority)) return { ok: false, message: "Could not open an account." };
    return submitRegister(authority, signed, body.payer != null ? body.payer : authority);
  }

  if (kind === "preview") {
    const qty = Number(body.quantity);
    if (!(qty > 0)) return { ok: true, liquidation: null };
    const marginUsd = Number(body.marginUsd);
    const ref = (await serverMark(symbol)) || Number(body.price) || Number(body.mark) || 0;
    const market = client.exchange.market(symbol);
    const liquidation = isolatedLiquidation(sideOf(body.side) === venue.Side.Bid, ref, qty, marginUsd, market);
    return { ok: true, liquidation };
  }

  const qty = Number(body.quantity);
  const price = Number(body.price);
  const side = sideOf(body.side);
  if (body.quantity != null && !(Number.isFinite(qty) && qty >= 0)) return { ok: false, message: "Enter a valid size." };
  if (body.price != null && body.price !== "" && !(Number.isFinite(price) && price >= 0)) return { ok: false, message: "Enter a valid price." };
  const ORDER_KINDS = new Set(["market", "limit", "stop", "replace"]);
  if (kind === "scale" && Array.isArray(body.levels)) {
    const total = body.levels.reduce((sum, l) => sum + (Number(l.price) > 0 && Number(l.quantity) > 0 ? Number(l.price) * Number(l.quantity) : 0), 0);
    const cap = Number(process.env.MAX_ORDER_USD || 5_000_000);
    if (total > cap) return { ok: false, message: "That ladder is larger than $" + cap.toLocaleString("en-US") + ". Split it up." };
  }
  if (ORDER_KINDS.has(kind) && qty > 0) {
    const ref = (await serverMark(symbol)) || price || Number(body.mark) || 0;
    const cap = Number(process.env.MAX_ORDER_USD || 5_000_000);
    if (ref > 0 && qty * ref > cap) return { ok: false, message: "That order is larger than $" + cap.toLocaleString("en-US") + ". Split it up." };
  }
  const flags = body.reduceOnly ? venue.OrderFlags.ReduceOnly : venue.OrderFlags.None;
  const tif = body.tif === "post" || body.tif === "ioc" ? body.tif : "gtc";
  let ixs = [];
  /** what a deposit carrying an activation repayment tells the trader */
  let rentNote = null;

  let sub = Math.max(0, Math.min(100, Math.floor(Number(body.subaccount) || 0)));
  const marketMetaEarly = symbol ? (() => { try { return client.exchange.market(symbol); } catch { return null; } })() : null;
  const forceIsolated = Boolean(marketMetaEarly?.isolatedOnly);
  const effectiveMargin = forceIsolated ? "isolated" : body.margin;
  if (forceIsolated && sub === 0 && kind !== "market" && kind !== "limit" && Number.isInteger(marketMetaEarly?.assetId)) {
    const existingIso = await allocateIsolatedSubaccountOnChain(authority, marketMetaEarly.assetId).catch(() => null);
    if (existingIso && !existingIso.needsRegistration) sub = existingIso.sub;
  }
  const tp = Number(body.takeProfit) || 0;
  const sl = Number(body.stopLoss) || 0;
  // a reduce-only order is capped at the live position, so a stale screen never produces a rejected close
  let qtyEff = qty;
  if (body.reduceOnly && (kind === "market" || kind === "limit") && qty > 0) {
    let checkSub = sub;
    if (effectiveMargin === "isolated" && checkSub === 0 && Number.isInteger(marketMetaEarly?.assetId)) {
      const existingIso = await allocateIsolatedSubaccountOnChain(authority, marketMetaEarly.assetId).catch(() => null);
      if (existingIso && !existingIso.needsRegistration) checkSub = existingIso.sub;
    }
    const [lots, dec] = await Promise.all([positionLots(authority, symbol, checkSub), lotDecimals(symbol)]);
    if (lots == null) return { ok: false, code: "network", message: "Your position could not be read just now. Try again in a moment." };
    if (!lots) return { ok: false, message: "Reduce only is on, but you have no open position in this market. Turn off Reduce only to open a new position." };
    if ((lots > 0) !== (side === venue.Side.Ask)) return { ok: false, message: "Reduce-only: this order would open or grow a position." };
    if (Number.isFinite(dec)) {
      const held = Math.abs(lots) / 10 ** dec;
      if (qty > held) qtyEff = held;
    }
  }

  if ((kind === "market" || kind === "limit") && effectiveMargin === "isolated") {
    if (!(qty > 0)) return { ok: false, message: "Enter a size." };
    if (kind === "limit" && !(price > 0)) return { ok: false, message: "Enter a price and a size." };
    const ours = await serverMark(symbol);
    const theirs = Number(body.mark);
    const mark = ours && !(theirs > 0 && Math.abs(theirs / ours - 1) < 0.02) ? ours : theirs;
    if (kind === "market" && !(mark > 0)) return { ok: false, message: "No price for this market right now. Try again in a moment." };
    const ref = kind === "limit" ? price : mark;
    const long = side === venue.Side.Bid;
    const problem = body.reduceOnly ? null : exitProblem(long, ref, tp, sl);
    if (problem) return { ok: false, message: problem };
    const market = client.exchange.market(symbol);
    if (!market || !Number.isInteger(market.assetId)) return { ok: false, message: "This market is not trading right now." };
    const maxLevAllowed = (market.leverageTiers || []).reduce((mx, t) => Math.max(mx, Number(t?.maxLeverage) || 0), 0) || 100;
    const leverage = Math.max(1, Math.min(maxLevAllowed, Number(body.leverage) || Math.min(5, maxLevAllowed)));
    const marginUsd = (qtyEff * ref) / leverage;
    const slip = Math.min(0.05, Math.max(0.001, Number(body.slippage) || 0.01));
    const touchPx = kind === "market"
      ? ((await serverBookTouch(symbol, side, qtyEff, { clientTouchPrice: body.touchPrice, mark })) ?? (Number(body.touchPrice) > 0 ? Number(body.touchPrice) : null))
      : null;

    let isoSub = sub > 0 ? sub : 0;
    const isoPosAuth = sub > 0 ? positionAuthority : undefined;
    const isoPayer = sub > 0 ? feePayer : authority;
    let needsRegistration = false;
    if (!isoSub) {
      const slot = await allocateIsolatedSubaccountOnChain(authority, market.assetId);
      if (!slot) return { ok: false, message: "All isolated subaccounts are currently in use. Close one first." };
      isoSub = slot.sub;
      needsRegistration = slot.needsRegistration;
    }

    const spreadLossUsd = kind === "market" && touchPx && touchPx > 0
      ? (long && touchPx > mark ? qtyEff * (touchPx - mark) : !long && touchPx < mark ? qtyEff * (mark - touchPx) : 0)
      : 0;
    const defaultTransferAmount = BigInt(Math.max(1, Math.ceil((marginUsd + spreadLossUsd) * 1.02 * 1e6)));

    const buildIsoInstructions = async (transferAmt) => {
      const isoIxs = [];
      if (needsRegistration) {
        isoIxs.push(await client.ixs.buildRegisterTrader({ authority, marginType: venue.MarginType.Isolated, traderPdaIndex: 0, traderSubaccountIndex: isoSub }));
      }
      isoIxs.push(await client.ixs.buildSyncParentToChild({ traderWallet: authority, traderPdaIndex: 0, traderSubaccountIndex: isoSub }));
      if (!body.reduceOnly && transferAmt > 0n) {
        isoIxs.push(await client.ixs.buildTransferCollateral({
          authority, positionAuthority: isoPosAuth, traderPdaIndex: 0, srcSubaccountIndex: 0, dstSubaccountIndex: isoSub, amount: transferAmt,
        }));
      }

      if (kind === "market") {
        const limit = computeMarketPriceLimit({ market, side, mark, touchPrice: touchPx, slip });
        const packet = await buildSafeMarketPacket(active, { symbol, side, qty: qtyEff, limit, flags });
        if (!packet) return { err: { ok: false, message: "Enter a valid size for this market." } };
        if (!(Number(packet.numBaseLots) > 0)) return { err: await minLotFailure(symbol) };
        isoIxs.push(await ixsClient.buildPlaceMarketOrder({
          authority, positionAuthority: isoPosAuth, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: isoSub,
        }));
        if (!body.reduceOnly && (tp > 0 || sl > 0)) {
          const { greater, less } = await exitTriggers(symbol, side, tp, sl);
          const create = await conditionalAccountIx(authority, isoPosAuth, isoPayer, isoSub);
          if (create) isoIxs.push(create);
          isoIxs.push(await ixsClient.buildPlacePositionConditionalOrder({
            authority, positionAuthority: isoPosAuth, payer: isoPayer, symbol, greaterTriggerOrder: greater, lessTriggerOrder: less, sizePercent: 100, traderPdaIndex: 0, traderSubaccountIndex: isoSub,
          }));
        }
      } else if (tif === "ioc") {
        const packet = await buildSafeMarketPacket(active, { symbol, side, qty: qtyEff, limit: priceStr(symbol, price), flags });
        if (!packet) return { err: { ok: false, message: "Enter a valid limit price and size." } };
        if (!(Number(packet.numBaseLots) > 0)) return { err: await minLotFailure(symbol) };
        isoIxs.push(await ixsClient.buildPlaceMarketOrder({
          authority, positionAuthority: isoPosAuth, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: isoSub,
        }));
        if (!body.reduceOnly && (tp > 0 || sl > 0)) {
          const { greater, less } = await exitTriggers(symbol, side, tp, sl);
          const create = await conditionalAccountIx(authority, isoPosAuth, isoPayer, isoSub);
          if (create) isoIxs.push(create);
          isoIxs.push(await ixsClient.buildPlacePositionConditionalOrder({
            authority, positionAuthority: isoPosAuth, payer: isoPayer, symbol, greaterTriggerOrder: greater, lessTriggerOrder: less, sizePercent: 100, traderPdaIndex: 0, traderSubaccountIndex: isoSub,
          }));
        }
      } else if (tif === "post" && !(tp > 0 || sl > 0)) {
        const postTouch = await serverBookTouch(symbol, side, 0);
        const postPx = clampPostOnlyPrice({ price, side, bestTouch: postTouch, tick: marketTickOf(symbol) });
        const packet = await buildSafeLimitPacket(active, { symbol, side, price: postPx, qty: qtyEff, flags });
        if (!packet) return { err: { ok: false, message: "Enter a valid limit price and size." } };
        if (!(Number(packet.numBaseLots) > 0)) return { err: await minLotFailure(symbol) };
        try {
          isoIxs.push(await ixsClient.buildPlacePostOnlyOrder({
            authority, positionAuthority: isoPosAuth, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: isoSub,
          }));
        } catch {
          return { err: { ok: false, message: "Post-only is not available for this order." } };
        }
      } else {
        const effLimPx = tif === "post"
          ? clampPostOnlyPrice({ price, side, bestTouch: await serverBookTouch(symbol, side, 0), tick: marketTickOf(symbol) })
          : price;
        const packet = await buildSafeLimitPacket(active, { symbol, side, price: effLimPx, qty: qtyEff, flags });
        if (!packet) return { err: { ok: false, message: "Enter a valid limit price and size." } };
        if (!(Number(packet.numBaseLots) > 0)) return { err: await minLotFailure(symbol) };
        const { greater, less } = body.reduceOnly ? { greater: null, less: null } : await exitTriggers(symbol, side, tp, sl);
        if (greater || less) {
          const create = await conditionalAccountIx(authority, isoPosAuth, isoPayer, isoSub);
          if (create) isoIxs.push(create);
          const tagged = { __kind: tif === "post" ? "PostOnly" : "Limit", ...packet };
          isoIxs.push(await ixsClient.buildPlaceLimitOrderWithConditionals({
            authority, positionAuthority: isoPosAuth, payer: isoPayer, symbol, orderPacket: tagged, greaterTriggerOrder: greater, lessTriggerOrder: less, traderPdaIndex: 0, traderSubaccountIndex: isoSub,
          }));
        } else {
          isoIxs.push(await ixsClient.buildPlaceLimitOrder({
            authority, positionAuthority: isoPosAuth, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: isoSub,
          }));
        }
      }
      return { isoIxs };
    };

    const builtIso = await buildIsoInstructions(defaultTransferAmount);
    if (builtIso.err) return builtIso.err;
    let isoIxs = builtIso.isoIxs;

    const packIsoAttempt = async (ixList) => {
      if (body.funding !== undefined) {
        const deposit = await fundingInstructions(authority, body.funding);
        if (!deposit?.length || !ixList.length) throw new Error("Empty Phoenix instructions");
        const combinedIso = [...deposit, ...ixList];
        const sponsor = await pickSponsor(authority, kind, isoPayer, combinedIso, body.gasless);
        const packed = await packFunded(authority, isoPosAuth, combinedIso, body.speed, sponsor);
        if (!packed.ok) return packed;
        return { ...packed, liquidation: isolatedLiquidation(long, ref, qtyEff, marginUsd, market) };
      }
      const sponsor = await pickSponsor(authority, kind, isoPayer, ixList, body.gasless);
      const tx = await pack(sponsor ? sponsor.publicKey.toBase58() : isoPayer, ixList, [], {
        speed: body.speed,
        sessionPayer: isoPayer !== authority,
        sponsorKp: sponsor,
        sponsorFor: sponsor ? authority : null,
      });
      return {
        ok: true,
        tx,
        liquidation: isolatedLiquidation(long, ref, qtyEff, marginUsd, market),
        ...(sponsor ? { sponsored: true, sponsor: sponsor.publicKey.toBase58() } : {}),
      };
    };

    try {
      return await packIsoAttempt(isoIxs);
    } catch (e) {
      const logText = (e?.logs || []).join("\n");
      if (e?.simulated && !e?.flightFee && /Insufficient withdrawable collateral:.*available 0 quote lots/i.test(logText)) {
        return { ok: false, code: "rejected", message: "Isolated margin needs USDC collateral. Deposit or swap to USDC first." };
      }
      const availMatch = e?.simulated && !e?.flightFee && !body.reduceOnly ? /available (\d+) quote lots/i.exec(logText) : null;
      if (availMatch) {
        const availLots = BigInt(availMatch[1]);
        if (availLots > 0n && availLots < defaultTransferAmount && Number(availLots) >= marginUsd * 0.94 * 1e6) {
          const clampedIso = await buildIsoInstructions(availLots);
          if (!clampedIso.err) return await packIsoAttempt(clampedIso.isoIxs);
        }
      }
      throw e;
    }
  }

  if (kind === "market") {
    if (!(qty > 0)) return { ok: false, message: "Enter a size." };
    // the server's mark wins when the client has none or is more than 2% away from it
    const theirs = Number(body.mark);
    const ours = await serverMark(symbol);
    const mark = ours && !(theirs > 0 && Math.abs(theirs / ours - 1) < 0.02) ? ours : theirs;
    if (!(mark > 0)) return { ok: false, message: "No price for this market right now. Try again in a moment." };
    const slip = Math.min(0.05, Math.max(0.001, Number(body.slippage) || 0.01));
    const marketMeta = client.exchange.market(symbol);
    const touchPx = (await serverBookTouch(symbol, side, qtyEff, { clientTouchPrice: body.touchPrice, mark })) ?? (Number(body.touchPrice) > 0 ? Number(body.touchPrice) : null);
    const limit = computeMarketPriceLimit({ market: marketMeta, side, mark, touchPrice: touchPx, slip });
    const problem = body.reduceOnly ? null : exitProblem(side === venue.Side.Bid, mark, tp, sl);
    if (problem) return { ok: false, message: problem };
    const packet = await buildSafeMarketPacket(client, { symbol, side, qty: qtyEff, limit, flags });
    if (!packet) return { ok: false, message: "Enter a valid size for this market." };
    if (!(Number(packet.numBaseLots) > 0)) return await minLotFailure(symbol);
    ixs = [await ixsClient.buildPlaceMarketOrder({ authority, positionAuthority, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: sub })];
    if (!body.reduceOnly && (tp > 0 || sl > 0)) {
      if (body.zeroRentTpFallback === true && tp > 0) {
        const tpSide = side === venue.Side.Bid ? venue.Side.Ask : venue.Side.Bid;
        const tpPkt = await buildSafeLimitPacket(client, { symbol, side: tpSide, price: tp, qty: qtyEff, flags: venue.OrderFlags.ReduceOnly });
        if (tpPkt && Number(tpPkt.numBaseLots) > 0) {
          ixs.push(await ixsClient.buildPlaceLimitOrder({ authority, positionAuthority, symbol, orderPacket: tpPkt, traderPdaIndex: 0, traderSubaccountIndex: sub }));
        }
      } else {
        // the exits ride in the same transaction: if the order does not fill, nothing is placed
        const { greater, less } = await exitTriggers(symbol, side, tp, sl);
        const create = await conditionalAccountIx(authority, positionAuthority, feePayer, sub);
        if (create) ixs.unshift(create);
        ixs.push(await ixsClient.buildPlacePositionConditionalOrder({
          authority, positionAuthority, payer: feePayer, symbol, greaterTriggerOrder: greater, lessTriggerOrder: less, sizePercent: 100, traderPdaIndex: 0, traderSubaccountIndex: sub,
        }));
      }
    }
  } else if (tif === "ioc" && kind === "limit") {
    if (!(qty > 0) || !(price > 0)) return { ok: false, message: "Enter a price and a size." };
    const problem = body.reduceOnly ? null : exitProblem(side === venue.Side.Bid, price, tp, sl);
    if (problem) return { ok: false, message: problem };
    const packet = await buildSafeMarketPacket(client, { symbol, side, qty: qtyEff, limit: priceStr(symbol, price), flags });
    if (!packet) return { ok: false, message: "Enter a valid limit price and size." };
    if (!(Number(packet.numBaseLots) > 0)) return await minLotFailure(symbol);
    ixs = [await ixsClient.buildPlaceMarketOrder({ authority, positionAuthority, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: sub })];
    if (!body.reduceOnly && (tp > 0 || sl > 0)) {
      const { greater, less } = await exitTriggers(symbol, side, tp, sl);
      const create = await conditionalAccountIx(authority, positionAuthority, feePayer, sub);
      if (create) ixs.unshift(create);
      ixs.push(await ixsClient.buildPlacePositionConditionalOrder({
        authority, positionAuthority, payer: feePayer, symbol, greaterTriggerOrder: greater, lessTriggerOrder: less, sizePercent: 100, traderPdaIndex: 0, traderSubaccountIndex: sub,
      }));
    }
  } else if (tif === "post" && kind === "limit" && !(tp > 0 || sl > 0)) {
    if (!(qty > 0) || !(price > 0)) return { ok: false, message: "Enter a price and a size." };
    const postTouch = await serverBookTouch(symbol, side, 0);
    const postPx = clampPostOnlyPrice({ price, side, bestTouch: postTouch, tick: marketTickOf(symbol) });
    const packet = await buildSafeLimitPacket(client, { symbol, side, price: postPx, qty: qtyEff, flags });
    if (!packet) return { ok: false, message: "Enter a valid limit price and size." };
    if (!(Number(packet.numBaseLots) > 0)) return await minLotFailure(symbol);
    try {
      ixs = [await ixsClient.buildPlacePostOnlyOrder({ authority, positionAuthority, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: sub })];
    } catch {
      return { ok: false, message: "Post-only is not available for this order." };
    }
  } else if (kind === "stop") {
    if (!(qty > 0) || !(price > 0)) return { ok: false, message: "Enter a price and a size." };
    const sample = await buildSafeLimitPacket(client, { symbol, side, price, qty });
    if (!sample) return { ok: false, message: "Enter a valid stop price and size." };
    if (!(Number(sample.numBaseLots) > 0)) return await minLotFailure(symbol);
    const direction = side === venue.Side.Bid ? venue.Direction.GreaterThan : venue.Direction.LessThan;
    const trig = trigger(direction, side, sample.priceInTicks);
    const create = await conditionalAccountIx(authority, positionAuthority, feePayer, sub);
    ixs = [...(create ? [create] : []), await ixsClient.buildPlacePositionConditionalOrder({
      authority, positionAuthority, payer: feePayer, symbol, traderPdaIndex: 0, traderSubaccountIndex: sub,
      greaterTriggerOrder: direction === venue.Direction.GreaterThan ? trig : null,
      lessTriggerOrder: direction === venue.Direction.LessThan ? trig : null,
      sizeBaseLots: sample.numBaseLots,
    })];
  } else if (kind === "replace") {
    const orders = Array.isArray(body.orders) ? body.orders : [];
    const mapped = [];
    for (const o of orders.slice(0, 8)) {
      const px = Number(o.price);
      if (!(px > 0) || o.orderSequenceNumber == null) continue;
      mapped.push({ priceInTicks: await ticks(symbol, sideOf(o.side), px), orderSequenceNumber: String(o.orderSequenceNumber) });
    }
    if (!mapped.length || !(price > 0) || !(qty > 0)) return { ok: false, message: "Nothing to update." };
    const packet = await buildSafeLimitPacket(client, { symbol, side, price, qty, flags });
    if (!packet) return { ok: false, message: "Enter a valid limit price and size." };
    if (!(Number(packet.numBaseLots) > 0)) return await minLotFailure(symbol);
    // tif "post": the new order may only rest (a chase re-pricing itself must never become a taker)
    ixs = [
      await ixsClient.buildCancelOrdersById({ authority, positionAuthority, symbol, orders: mapped, traderPdaIndex: 0, traderSubaccountIndex: sub }),
      tif === "post"
        ? await ixsClient.buildPlacePostOnlyOrder({ authority, positionAuthority, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: sub })
        : await ixsClient.buildPlaceLimitOrder({ authority, positionAuthority, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: sub }),
    ];
  } else if (kind === "scale") {
    // a ladder of resting limit orders in one transaction: [{price, quantity}] × up to 8
    if (body.margin === "isolated") return { ok: false, message: "Scale orders use cross margin. Switch the ticket to cross." };
    const levels = (Array.isArray(body.levels) ? body.levels : []).map((l) => ({ price: Number(l.price), quantity: Number(l.quantity) })).filter((l) => l.price > 0 && l.quantity > 0).slice(0, 8);
    if (levels.length < 2) return { ok: false, message: "A scale order needs at least two price levels." };
    ixs = [];
    for (const level of levels) {
      const packet = await buildSafeLimitPacket(client, { symbol, side, price: level.price, qty: level.quantity, flags });
      if (!packet) return { ok: false, message: "Enter valid ladder prices and sizes." };
      if (!(Number(packet.numBaseLots) > 0)) return { ok: false, message: "Each level must be at least one lot. Use fewer levels or a larger size." };
      ixs.push(tif === "post"
        ? await ixsClient.buildPlacePostOnlyOrder({ authority, positionAuthority, symbol, orderPacket: packet })
        : await ixsClient.buildPlaceLimitOrder({ authority, positionAuthority, symbol, orderPacket: packet }));
    }
  } else if (kind === "limit" || kind === "stop") {
    if (!(qty > 0) || !(price > 0)) return { ok: false, message: "Enter a price and a size." };
    const effLimPx = kind === "limit" && tif === "post"
      ? clampPostOnlyPrice({ price, side, bestTouch: await serverBookTouch(symbol, side, 0), tick: marketTickOf(symbol) })
      : price;
    const packet = await buildSafeLimitPacket(client, { symbol, side, price: effLimPx, qty: qtyEff, flags });
    if (!packet) return { ok: false, message: "Enter a valid limit price and size." };
    if (!(Number(packet.numBaseLots) > 0)) return await minLotFailure(symbol);
    const problem = body.reduceOnly ? null : exitProblem(side === venue.Side.Bid, price, tp, sl);
    if (problem) return { ok: false, message: problem };
    const { greater, less } = body.reduceOnly ? { greater: null, less: null } : await exitTriggers(symbol, side, tp, sl);
    if (greater || less) {
      // one instruction: the limit and its take-profit / stop-loss; the TP/SL account is created first if new
      const create = await conditionalAccountIx(authority, positionAuthority, feePayer, sub);
      const tagged = { __kind: tif === "post" ? "PostOnly" : "Limit", ...packet };
      ixs = [...(create ? [create] : []), await ixsClient.buildPlaceLimitOrderWithConditionals({
        authority, positionAuthority, payer: feePayer, symbol, orderPacket: tagged, greaterTriggerOrder: greater, lessTriggerOrder: less, traderPdaIndex: 0, traderSubaccountIndex: sub,
      })];
    } else {
      ixs = [await ixsClient.buildPlaceLimitOrder({ authority, positionAuthority, symbol, orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: sub })];
    }
  } else if (kind === "bracket") {
    // TP/SL for an open position. `side` is the position's side. Existing exits for the position are
    // cancelled in the same transaction so a moved stop replaces the old one instead of adding to it.
    const long = side === venue.Side.Bid;
    if (!(tp > 0) && !(sl > 0) && !body.clear) return { ok: false, message: "Set a take-profit or a stop-loss price." };
    const mark = await serverMark(symbol);
    const problem = exitProblem(long, mark, tp, sl);
    if (problem) return { ok: false, message: problem.replace("the entry price", "the current price") };
    const cancels = await cancelExitsIxs(authority, positionAuthority, symbol, sub);
    ixs = [...cancels];
    if (tp > 0 || sl > 0) {
      const { greater, less } = await exitTriggers(symbol, side, tp, sl);
      const create = await conditionalAccountIx(authority, positionAuthority, feePayer, sub);
      if (create) ixs.unshift(create);
      ixs.push(await client.ixs.buildPlacePositionConditionalOrder({
        authority, positionAuthority, payer: feePayer, symbol, greaterTriggerOrder: greater, lessTriggerOrder: less, sizePercent: 100, traderPdaIndex: 0, traderSubaccountIndex: sub,
      }));
    }
    if (!ixs.length) return { ok: false, message: "There are no exits to remove." };
  } else if (kind === "cancel-all") {
    ixs = [await client.ixs.buildCancelAll({ authority, positionAuthority, symbol, traderPdaIndex: 0, traderSubaccountIndex: sub })];
  } else if (kind === "cancel") {
    const orders = Array.isArray(body.orders) ? body.orders : [];
    if (!orders.length) return { ok: false, message: "Nothing to cancel." };
    const mapped = [];
    for (const o of orders.slice(0, 16)) {
      const px = Number(o.price);
      if (!(px > 0) || o.orderSequenceNumber == null) continue;
      mapped.push({ priceInTicks: await ticks(symbol, sideOf(o.side), px), orderSequenceNumber: String(o.orderSequenceNumber) });
    }
    if (!mapped.length) return { ok: false, message: "Nothing to cancel." };
    ixs = [await client.ixs.buildCancelOrdersById({ authority, positionAuthority, symbol, orders: mapped, traderPdaIndex: 0, traderSubaccountIndex: sub })];
  } else if (kind === "delegate") {
    const session = String(body.session || "");
    if (!KEY.test(session)) return { ok: false, message: "Could not approve one-click." };
    const reqLamports = Math.floor(Number(body.fundLamports || 0));
    let lamports = reqLamports;
    let rescueSolIx = null;
    let walletBal = null;
    if (reqLamports > 0) {
      walletBal = await rpcCall("getBalance", [authority, { commitment: "confirmed" }]).then((r) => Number(r?.value)).catch(() => null);
      if (Number.isFinite(walletBal)) {
        const plan = sessionFundingLamports(reqLamports, walletBal);
        if (!plan.ok) {
          // Atomic 1-TX Rescue: if the trader holds SOL collateral in Phoenix, withdraw just enough SOL in the SAME delegate TX!
          const mine = await nativeSolOf(authority).catch(() => null);
          if (mine && mine.lamports >= 5_000_000n) {
            const pullNum = Math.min(Number(mine.lamports), Math.max(15_000_000, reqLamports + 3_000_000));
            const ixc = ixClient();
            const req = await venue.fetchRequiredAccounts(ixc);
            const traderAccount = await client.pda.getTraderAddress({ authority, traderPdaIndex: 0, subaccountIndex: 0 });
            rescueSolIx = venue.buildWithdrawNativeSolIx({
              trader: authority,
              traderAccount,
              perpAssetMap: req.perpAssetMapKey,
              destination: authority,
              withdrawQueue: req.withdrawQueueKey,
              action: { kind: "withExcess", lamports: BigInt(pullNum) },
              globalTraderIndex: req.globalTraderIndexAddresses,
              activeTraderBuffer: req.arenaAddresses,
            });
            lamports = Math.min(reqLamports, Math.max(2_000_000, pullNum - 2_000_000));
          } else {
            return plan;
          }
        } else {
          lamports = plan.lamports;
        }
      }
    }
    // the opt-out first: the session key is never the account's authority without it
    ixs = [
      ...(rescueSolIx ? [rescueSolIx] : []),
      await swapOffIx(authority, 0),
      await client.ixs.buildDelegateTrader({
        traderWallet: authority,
        traderPdaIndex: 0,
        traderSubaccountIndex: 0,
        newPositionAuthority: session,
      }),
    ];
    const extra = lamports > 0 ? [SystemProgram.transfer({ fromPubkey: new PublicKey(authority), toPubkey: new PublicKey(session), lamports })] : [];
    const sponsor = rescueSolIx && walletBal != null && walletBal < 200_000
      ? await pickSponsor(authority, kind, authority, [...ixs, ...extra], true)
      : null;
    const tx = await pack(sponsor ? sponsor.publicKey.toBase58() : authority, ixs, extra, {
      sponsorKp: sponsor,
      sponsorFor: sponsor ? authority : null,
    });
    return { ok: true, tx, ...(rescueSolIx ? { rescuedSol: true } : {}), ...(sponsor ? { sponsored: true, sponsor: sponsor.publicKey.toBase58() } : {}) };
  } else if (kind === "harden") {
    // For accounts handed to a key before 18 Nov 2026, when the opt-out was not part of the hand-over: every
    // subaccount of the wallet whose authority is another key and that still allows swaps says no, in one approval.
    const all = Array.from({ length: 101 }, (_, i) => i);
    let subs;
    try { subs = (await subsOnChain(authority, all)).filter(Boolean); } catch { return { ok: false, code: "network", message: "Your account could not be read just now. Try again in a moment." }; }
    const open = subs.filter((x) => x.positionAuthority !== authority && !x.swapOff);
    if (body.check) return { ok: true, open: open.map((x) => x.sub), handed: subs.filter((x) => x.positionAuthority !== authority).map((x) => x.sub) };
    if (!open.length) return { ok: true, already: true };
    const list = [];
    for (const x of open.slice(0, 8)) list.push(await swapOffIx(authority, x.sub));
    return { ok: true, tx: await pack(authority, list), subaccounts: open.slice(0, 8).map((x) => x.sub) };
  } else if (kind === "undelegate") {
    // one-click off: the owner becomes position authority again. The session key's leftover SOL is swept
    // in the same transaction when the browser still has the key (it co-signs; the wallet signs first).
    const session = String(body.session || "");
    const ixs = [await client.ixs.buildDelegateTrader({ traderWallet: authority, traderPdaIndex: 0, traderSubaccountIndex: 0, newPositionAuthority: authority })];
    const extra = [];
    if (KEY.test(session)) {
      const bal = await rpcCall("getBalance", [session, { commitment: "confirmed" }]).then((r) => Number(r?.value || 0)).catch(() => 0);
      const keep = 5000 + 890_880; // fee + rent floor so the account is not left dust-locked
      if (bal > keep) extra.push(SystemProgram.transfer({ fromPubkey: new PublicKey(session), toPubkey: new PublicKey(authority), lamports: bal - keep }));
    }
    return { ok: true, tx: await pack(authority, ixs, extra, { skipSimulation: extra.length > 0 }) };
  } else if (kind === "maker-setup" || kind === "maker-teardown") {
    // Everytick Maker trades from an isolated subaccount of the owner's trader account with a server-held
    // delegate. Setup: open the subaccount if needed, move collateral into it from the cross account, hand it
    // to the delegate, and send the delegate SOL for fees. Teardown: take it back and return the collateral
    // to the cross account. Both are signed by the owner.
    const delegate = String(body.delegate || "");
    if (kind === "maker-setup" && !KEY.test(delegate)) return { ok: false, message: "The maker key is missing." };
    const SUB = Math.max(1, Math.min(100, Number(process.env.MAKER_SUBACCOUNT || 97)));
    let cross = null, mine = null;
    if (kind === "maker-setup") {
      try {
        const [c0, cSub] = await subsOnChain(authority, [0, SUB]);
        if (c0) cross = { collateral: String(Math.round(c0.collateralUsd * 1e6)) };
        if (cSub) mine = { collateral: String(Math.round(cSub.collateralUsd * 1e6)), positions: Array.from({ length: cSub.positions }), orders: [] };
      } catch { /* fallback to phoenixApi below */ }
    }
    if (!cross && !mine) {
      const state = await phoenixApi("/v1/trader/state/" + authority + "?traderPdaIndex=0", {}, 8000).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const subs = state?.snapshot?.subaccounts || [];
      cross = subs.find((x) => x.subaccountIndex === 0) || null;
      mine = subs.find((x) => x.subaccountIndex === SUB) || null;
    }
    if (kind === "maker-setup") {
      const usd = Number(body.amount);
      if (!(usd >= 10)) return { ok: false, message: "Fund the maker with at least $10." };
      if (!cross || Number(cross.collateral) / 1e6 < usd) return { ok: false, message: "Deposit at least that much first; the maker is funded from your account." };
      const busy = mine && ((mine.positions || []).length || (mine.orders || []).some((b) => (b.orders || []).length));
      if (busy) return { ok: false, message: "Subaccount " + SUB + " already has a position or orders. Close them before starting the maker." };
      const ixs = [];
      // A new subaccount takes no collateral until it has its parent's capabilities: without the copy mainnet
      // refuses the transfer (CapabilityDenied; simulated 18 Nov 2026, when this set-up had never run live).
      if (!mine) ixs.push(await client.ixs.buildRegisterTrader({ authority, marginType: venue.MarginType.Isolated, traderPdaIndex: 0, traderSubaccountIndex: SUB }), await client.ixs.buildSyncParentToChild({ traderWallet: authority, traderPdaIndex: 0, traderSubaccountIndex: SUB }));
      ixs.push(await client.ixs.buildTransferCollateral({ authority, traderPdaIndex: 0, srcSubaccountIndex: 0, dstSubaccountIndex: SUB, amount: BigInt(Math.round(usd * 1e6)) }));
      ixs.push(await swapOffIx(authority, SUB));
      ixs.push(await client.ixs.buildDelegateTrader({ traderWallet: authority, traderPdaIndex: 0, traderSubaccountIndex: SUB, newPositionAuthority: delegate }));
      const lamports = Math.max(0, Math.min(1e9, Math.floor(Number(body.fundLamports || 50_000_000))));
      return { ok: true, txs: [await pack(authority, ixs, lamports > 0 ? [SystemProgram.transfer({ fromPubkey: new PublicKey(authority), toPubkey: new PublicKey(delegate), lamports })] : [])] };
    }
    if (!mine) return { ok: false, message: "There is no maker account to close." };
    if ((mine.positions || []).length) return { ok: false, message: "The maker still holds a position. Stop it and wait for it to close." };
    const ixs = [await client.ixs.buildDelegateTrader({ traderWallet: authority, traderPdaIndex: 0, traderSubaccountIndex: SUB, newPositionAuthority: authority })];
    // any resting quote would hold margin and block the transfer back; the owner is the authority again here
    for (const book of mine.orders || []) {
      if (!book?.symbol || !(book.orders || []).length) continue;
      ixs.push(await client.ixs.buildCancelAll({ authority, positionAuthority: authority, symbol: book.symbol, traderPdaIndex: 0, traderSubaccountIndex: SUB }));
    }
    if (Number(mine.collateral) > 0) ixs.push(await client.ixs.buildTransferCollateralChildToParent({ authority, traderPdaIndex: 0, childSubaccountIndex: SUB }));
    return { ok: true, txs: [await pack(authority, ixs)] };
  } else if (kind === "fund" && body.funding) {
    // Funding is prepended below, including for deposit-only requests.
  } else if (kind === "deposit") {
    const usd = Number(body.amount);
    if (!(usd > 0)) return { ok: false, message: "Enter an amount." };
    let depositAtoms = BigInt(Math.round(usd * 1e6));
    // a sponsored activation is paid back here, in the same transaction, once
    const repay = await rentRepayFor(authority).catch(() => null);
    if (repay) {
      const have = await walletUsdcAtoms(authority);
      const fit = have == null ? { ok: true, depositAtoms, trimmed: false } : fitDepositWithRepay(depositAtoms, repay.atoms, have);
      if (!fit.ok) {
        return { ok: false, message: "Keep $" + (repay.atoms / 1e6).toFixed(2) + " more USDC in your wallet: your first deposit pays back the one-time Margin account deposit." };
      }
      depositAtoms = fit.depositAtoms;
      rentNote = { rentRepayUsdc: repay.atoms / 1e6, depositUsdc: Number(depositAtoms) / 1e6, ...(fit.trimmed ? { depositTrimmed: true } : {}) };
    }
    const built = await venue.buildDepositFlow({ authority, amount: depositAtoms }, ixClient());
    ixs = built.instructions || [];
    if (!ixs.length) return { ok: false, message: "Could not prepare the deposit." };
    if (repay) {
      ixs = [...ixs, repay.ix];
      rentLedger.markBuilt(authority);
    }
  } else if (kind === "deposit-sol" || kind === "withdraw-sol") {
    // SOL as collateral (Phoenix, since 16 Sep 2026): counted at its value less Phoenix's margin discount (20% at the
    // time of writing), within per-trader and exchange-wide caps. The wallet signs; one-click cannot move collateral.
    if (positionAuthority) return { ok: false, message: "Moving collateral needs your wallet, not one-click." };
    const lamports = BigInt(Math.max(0, Math.round((Number(body.amount) || 0) * 1e9)));
    const ixc = ixClient();
    if (kind === "deposit-sol") {
      const [gc, mine, wallet] = await Promise.all([venue.fetchGlobalConfiguration({ client: ixc }), nativeSolOf(authority), rpcCall("getBalance", [authority, { commitment: "confirmed" }]).then((r) => BigInt(r?.value || 0)).catch(() => 0n)]);
      const meta = gc.nativeSolSpotMetadata;
      const plan = solDepositPlan({ lamports, walletLamports: wallet, perTraderMax: mine.max ?? meta.maxPerTraderBalance, mine: mine.lamports, globalMax: meta.maxGlobalBalance, globalNow: meta.currGlobalBalance });
      if (!plan.ok) return plan;
      const flow = await venue.buildNativeSolDepositFlow({ authority, lamports }, ixc);
      const sponsor = await pickSponsor(authority, kind, authority, flow.instructions, body.gasless);
      const tx = await pack(sponsor ? sponsor.publicKey.toBase58() : authority, flow.instructions, [], {
        speed: body.speed,
        sponsorKp: sponsor,
        sponsorFor: sponsor ? authority : null,
      });
      return { ok: true, tx, ...(sponsor ? { sponsored: true, sponsor: sponsor.publicKey.toBase58() } : {}) };
    }
    const mine = await nativeSolOf(authority);
    const all = body.all === true;
    if (!all && !(lamports > 0n)) return { ok: false, message: "Enter an amount." };
    if (all && mine.known && mine.lamports === 0n) return { ok: false, message: "You have no SOL as collateral." };
    if (mine.known && !all && lamports > mine.lamports) return { ok: false, message: "You have " + (Number(mine.lamports) / 1e9).toFixed(4) + " SOL as collateral." };
    const req = await venue.fetchRequiredAccounts(ixc);
    const traderAccount = await client.pda.getTraderAddress({ authority, traderPdaIndex: 0, subaccountIndex: 0 });
    const ix = venue.buildWithdrawNativeSolIx({
      trader: authority, traderAccount, perpAssetMap: req.perpAssetMapKey, destination: authority, withdrawQueue: req.withdrawQueueKey,
      action: all ? { kind: "withExcess", lamports: mine.lamports } : { kind: "withExcess", lamports },
      globalTraderIndex: req.globalTraderIndexAddresses, activeTraderBuffer: req.arenaAddresses,
    });
    const sponsor = await pickSponsor(authority, kind, authority, [ix], body.gasless);
    const tx = await pack(sponsor ? sponsor.publicKey.toBase58() : authority, [ix], [], {
      speed: body.speed,
      sponsorKp: sponsor,
      sponsorFor: sponsor ? authority : null,
    });
    return { ok: true, tx, ...(sponsor ? { sponsored: true, sponsor: sponsor.publicKey.toBase58() } : {}) };
  } else if (kind === "withdraw") {
    if (positionAuthority) return { ok: false, message: "Withdrawals need your wallet, not one-click." };
    const usd = Number(body.amount);
    if (!(usd > 0)) return { ok: false, message: "Enter an amount." };
    const built = await venue.buildWithdrawFlow({ authority, amount: BigInt(Math.floor(usd * 1e6)) }, ixClient());
    ixs = built.instructions || [];
    if (!ixs.length) return { ok: false, message: "Could not prepare the withdrawal." };
    const sponsor = await pickSponsor(authority, kind, authority, ixs, body.gasless);
    const tx = await pack(sponsor ? sponsor.publicKey.toBase58() : authority, ixs, [], {
      speed: body.speed,
      sponsorKp: sponsor,
      sponsorFor: sponsor ? authority : null,
    });
    return { ok: true, tx, ...(sponsor ? { sponsored: true, sponsor: sponsor.publicKey.toBase58() } : {}) };
  } else if (kind === "twap") {
    return { ok: false, code: "unavailable", message: "TWAP slices are market orders sent from the terminal on a timer; send them as kind \"market\"." };
  } else {
    return { ok: false, message: "This order type is not available yet." };
  }

  // Auto-reclaim cross subaccount 0 positionAuthority when the wallet itself signs (`!positionAuthority && sub === 0`)
  // while an expired, low-SOL, or another-device 1-click key is still set on chain, so Limit/Market/Cancel orders never stall.
  const RECLAIMABLE_KINDS = new Set(["market", "limit", "stop", "replace", "scale", "bracket", "cancel", "cancel-all"]);
  const autoDelegate = sub === 0 && !positionAuthority && feePayer === authority && KEY.test(String(body.autoDelegate || "")) && body.autoDelegate !== authority
    ? String(body.autoDelegate)
    : null;
  let autoDelegateIxs = null;
  let autoDelegateExtra = [];
  if (sub === 0 && !positionAuthority && feePayer === authority && RECLAIMABLE_KINDS.has(kind) && ixs.length > 0) {
    try {
      const [c0] = await subsOnChain(authority, [0]);
      if (needsAuthorityReclaim(sub, positionAuthority, c0?.positionAuthority, authority)) {
        const reclaimIx = await client.ixs.buildDelegateTrader({
          traderWallet: authority,
          traderPdaIndex: 0,
          traderSubaccountIndex: 0,
          newPositionAuthority: authority,
        });
        ixs = [reclaimIx, ...ixs];
      }
      if (autoDelegate && c0?.positionAuthority !== autoDelegate && (kind === "market" || kind === "limit" || kind === "scale" || kind === "stop")) {
        autoDelegateIxs = [
          ...(c0?.swapOff ? [] : [await swapOffIx(authority, 0)]),
          await client.ixs.buildDelegateTrader({
            traderWallet: authority,
            traderPdaIndex: 0,
            traderSubaccountIndex: 0,
            newPositionAuthority: autoDelegate,
          }),
        ];
        const wBal = await walletLamportsCached(authority);
        if (Number.isFinite(wBal) && wBal >= 18_000_000) {
          const plan = sessionFundingLamports(3_500_000, wBal);
          if (plan.ok && plan.lamports > 0) {
            autoDelegateExtra = [SystemProgram.transfer({ fromPubkey: new PublicKey(authority), toPubkey: new PublicKey(autoDelegate), lamports: plan.lamports })];
          }
        }
      }
    } catch { /* proceed with built instructions if chain pre-read unavailable */ }
  }

  if (body.funding !== undefined) {
    try {
      const deposit = await fundingInstructions(authority, body.funding);
      if (!deposit?.length || (kind !== "fund" && !ixs.length)) throw new Error("Empty Phoenix instructions");
      // a sponsored activation is paid back inside the first wallet-funded order too, when the wallet has the room
      let repayIxs = [];
      const repay = await rentRepayFor(authority).catch(() => null);
      if (repay) {
        const have = await walletUsdcAtoms(authority);
        const usdcFunding = body.funding?.asset === "USDC" || body.funding?.asset === USDC_MINT_ADDR || body.funding?.mint === USDC_MINT_ADDR;
        const spend = usdcFunding ? BigInt(String(body.funding?.atoms ?? body.funding?.amountUnits ?? "0")) : 0n;
        if (have != null && spend + BigInt(repay.atoms) <= have) {
          repayIxs = [repay.ix];
          rentNote = { rentRepayUsdc: repay.atoms / 1e6 };
          rentLedger.markBuilt(authority);
        }
      }
      if (autoDelegate && autoDelegateIxs?.length) {
        try {
          const withDelegate = [...deposit, ...ixs, ...autoDelegateIxs, ...autoDelegateExtra, ...repayIxs];
          const sp = await pickSponsor(authority, kind, feePayer, withDelegate, body.gasless);
          const out = await packFunded(authority, positionAuthority, withDelegate, body.speed, sp);
          if (out?.ok) return { ...out, ...(rentNote || {}), delegated: autoDelegate };
        } catch { /* fall back to plain funded order if tx exceeds size limit */ }
      }
      const combined = [...deposit, ...ixs, ...repayIxs];
      const sponsor = await pickSponsor(authority, kind, feePayer, combined, body.gasless);
      const out = await packFunded(authority, positionAuthority, combined, body.speed, sponsor);
      return out?.ok ? { ...out, ...(rentNote || {}) } : out;
    } catch (e) {
      if (e?.simulated && e?.flightFee) throw e;
      const msg = String(e.message || "");
      const missingAcct = e?.code === "account" || isMissingTraderAccount(e?.logs, msg);
      const safeMsg = /^[A-Z]/.test(msg) && /[.!]$/.test(msg) && msg.length <= 200 && !/0x[0-9a-f]{2,}|Error:|account not found/i.test(msg);
      return {
        ok: false,
        ...(missingAcct ? { code: "account" } : {}),
        message: safeMsg ? msg : "Could not verify the deposit and order with Phoenix. Refresh and try again.",
      };
    }
  }
  if (autoDelegate && autoDelegateIxs?.length) {
    try {
      const withDelIxs = [...ixs, ...autoDelegateIxs];
      const sp = await pickSponsor(authority, kind, feePayer, [...withDelIxs, ...autoDelegateExtra], body.gasless, positionAuthority);
      const effPayer = sp ? sp.publicKey.toBase58() : feePayer;
      const delTx = await pack(effPayer, withDelIxs, sp ? [] : autoDelegateExtra, {
        speed: body.speed,
        symbol,
        sessionPayer: false,
        sponsorKp: sp,
        sponsorFor: sp ? authority : null,
      });
      return {
        ok: true,
        tx: delTx,
        delegated: autoDelegate,
        ...(sp ? { sponsored: true, sponsor: sp.publicKey.toBase58() } : {}),
      };
    } catch { /* fall back to plain order if bundled delegate fails simulation or size */ }
  }
  const refillIx = await autoPhoenixSolGasRefillIx(authority, feePayer, kind);
  const candidateIxs = refillIx ? [refillIx, ...ixs] : ixs;
  const sponsor = await pickSponsor(authority, kind, feePayer, candidateIxs, body.gasless, positionAuthority);
  const effectivePayer = sponsor ? sponsor.publicKey.toBase58() : feePayer;
  let tx;
  let gasRefilled = false;
  if (refillIx) {
    try {
      tx = await pack(effectivePayer, candidateIxs, [], {
        speed: body.speed,
        sessionPayer: feePayer !== authority,
        sponsorKp: sponsor,
        sponsorFor: sponsor ? authority : null,
      });
      gasRefilled = true;
    } catch {
      // If all Phoenix SOL is locked as active margin, transparently fall back to the plain order.
      tx = await pack(effectivePayer, ixs, [], {
        speed: body.speed,
        sessionPayer: feePayer !== authority,
        sponsorKp: sponsor,
        sponsorFor: sponsor ? authority : null,
      });
    }
  } else {
    const hasConditionals = tp > 0 || sl > 0 || kind === "bracket";
    const fastSkipSim = body.fast === true && !hasConditionals && feePayer !== authority && !sponsor && Object.prototype.hasOwnProperty.call(FAST_CU_BUDGET, kind);
    try {
      tx = await pack(effectivePayer, ixs, [], {
        speed: body.speed,
        symbol,
        sessionPayer: feePayer !== authority,
        skipSimulation: fastSkipSim,
        cuBudget: fastSkipSim ? FAST_CU_BUDGET[kind] : undefined,
        sponsorKp: sponsor,
        sponsorFor: sponsor ? authority : null,
      });
    } catch (packErr) {
      if (packErr?.code === "low-sol" && feePayer === authority && !sponsor && Number(packErr.needLamports) > 0) {
        const rentRefillIx = await autoPhoenixSolGasRefillIx(authority, feePayer, kind, Number(packErr.needLamports) + 2_500_000);
        if (rentRefillIx) {
          tx = await pack(effectivePayer, [rentRefillIx, ...ixs], [], {
            speed: body.speed,
            symbol,
            sessionPayer: false,
          });
          gasRefilled = true;
        } else {
          throw packErr;
        }
      } else {
        throw packErr;
      }
    }
  }
  return {
    ok: true,
    tx,
    ...(gasRefilled ? { gasRefilled: true } : {}),
    ...(rentNote || {}),
    ...(sponsor ? { sponsored: true, sponsor: sponsor.publicKey.toBase58() } : {}),
  };
}

const GAS_REFILL_KINDS = new Set(["market", "limit", "stop", "cancel", "replace", "bracket", "close-all"]);
const GAS_REFILL_TRIGGER_LAMPORTS = 5_000_000; // < 0.005 SOL in native wallet triggers automatic top-up from Phoenix SOL collateral
const GAS_REFILL_TARGET_LAMPORTS = 10_000_000n; // withdraw up to 0.01 SOL into wallet inside the same order TX

/**
 * When a trader's native wallet SOL is low (< 0.005 SOL) but they have SOL posted inside Phoenix,
 * atomically withdraw up to 0.01 SOL back to their wallet inside the same order transaction so
 * gas seamlessly comes out of their Phoenix SOL balance.
 */
async function autoPhoenixSolGasRefillIx(authority, feePayer, kind, minWalletLamports = GAS_REFILL_TRIGGER_LAMPORTS) {
  if (feePayer !== authority || !GAS_REFILL_KINDS.has(kind)) return null;
  try {
    const wBal = await walletLamportsCached(authority);
    if (wBal >= minWalletLamports) return null;
    const mine = await nativeSolOf(authority);
    if (!mine.known || mine.lamports < 5_000_000n) return null;
    const desired = BigInt(Math.max(Number(GAS_REFILL_TARGET_LAMPORTS), Math.ceil(minWalletLamports - wBal + 2_000_000)));
    const withdrawLamports = mine.lamports > desired + 1_000_000n
      ? desired
      : mine.lamports - 1_000_000n;
    if (withdrawLamports < 3_000_000n) return null;
    const ixc = ixClient();
    const [req, traderAccount] = await Promise.all([
      venue.fetchRequiredAccounts(ixc),
      client.pda.getTraderAddress({ authority, traderPdaIndex: 0, subaccountIndex: 0 }),
    ]);
    return venue.buildWithdrawNativeSolIx({
      trader: authority,
      traderAccount,
      perpAssetMap: req.perpAssetMapKey,
      destination: authority,
      withdrawQueue: req.withdrawQueueKey,
      action: { kind: "withExcess", lamports: withdrawLamports },
      globalTraderIndex: req.globalTraderIndexAddresses,
      activeTraderBuffer: req.arenaAddresses,
    });
  } catch {
    return null;
  }
}

/**
 * How much of a SOL deposit Phoenix will count as collateral, and whether the wallet can pay it. SyncNative clamps a
 * deposit to the per-trader and exchange-wide caps instead of refusing it, so lamports past the cap would sit in the
 * trader account uncounted: the deposit is refused before it is signed instead, with the room that is left. The
 * wallet keeps 0.002 SOL (~25x tx fee) for network fees.
 */
const SOL_FEE_RESERVE = 2_000_000n;
function solDepositPlan({ lamports, walletLamports, perTraderMax, mine, globalMax, globalNow }) {
  if (!(lamports > 0n)) return { ok: false, message: "Enter an amount." };
  const room = [perTraderMax - mine, globalMax - globalNow].reduce((a, b) => (b < a ? b : a));
  if (room <= 0n) return { ok: false, message: "Phoenix is not taking more SOL as collateral right now (its cap is full)." };
  if (lamports > room) return { ok: false, message: "Phoenix takes at most " + (Number(room) / 1e9).toFixed(4) + " SOL more as collateral right now." };
  if (walletLamports < lamports + SOL_FEE_RESERVE) return { ok: false, message: "Not enough SOL in your wallet: keep about 0.002 SOL for fees." };
  return { ok: true };
}
/** The client the SDK's flows ask for (an instruction client): Phoenix's addresses, the exchange, and account reads on our lanes. */
// An RPC-derived snapshot aliases usdcMint to the Phoenix receipt mint. Ember needs the two distinct mints.
function ixClient(exchange = client.exchange) {
  return {
    addresses: { phoenixProgramAddress: venue.PHOENIX_PROGRAM_ADDRESS, logAuthorityAddress: venue.PHOENIX_LOG_AUTHORITY_ADDRESS, globalConfigurationAddress: venue.PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, usdcMintAddress: venue.USDC_MINT_ADDRESS, emberStateAddress: venue.EMBER_STATE_ADDRESS },
    exchange,
    fetchAccount: async (address) => {
      const r = await rpcCall("getAccountInfo", [String(address), { encoding: "base64", commitment: "confirmed" }]);
      if (!r?.value) throw new Error("account not found " + address);
      return { data: new Uint8Array(Buffer.from(r.value.data[0], "base64")) };
    },
  };
}
/** The trader's SOL collateral now, in lamports: read from our own node first, Phoenix API only as fallback. */
async function nativeSolOf(authority) {
  try {
    const address = await venue.getPhoenixTraderSubaccountAddress({ authority, traderPdaIndex: 0, subaccountIndex: 0 });
    const info = await rpcCall("getAccountInfo", [String(address), { encoding: "base64", commitment: "confirmed" }]);
    if (info?.value) {
      const trader = venue.decodeTrader(new Uint8Array(Buffer.from(info.value.data[0], "base64")));
      const sol = (trader.spotCollaterals || []).find((c) => Number(c.assetIndex) === Number(venue.NATIVE_SOL_ASSET_INDEX));
      return {
        lamports: sol ? BigInt(String(sol.balance || "0")) : 0n,
        max: sol?.maxPerTraderBalanceOverride != null ? BigInt(String(sol.maxPerTraderBalanceOverride)) : null,
        known: true,
      };
    }
    return { lamports: 0n, max: null, known: true };
  } catch { /* fallback below */ }
  const st = await phoenixApi("/v1/trader/state/" + authority + "?traderPdaIndex=0", {}, 6000).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const subs = st?.snapshot?.subaccounts || [];
  const sol = (subs.find((x) => x.subaccountIndex === 0)?.spotCollaterals || st?.snapshot?.spotCollaterals || []).find((c) => c.symbol === "SOL" || Number(c.assetIndex) === Number(venue.NATIVE_SOL_ASSET_INDEX));
  return { lamports: sol ? BigInt(String(sol.balance || "0")) : 0n, max: sol?.maxBalance ? BigInt(String(sol.maxBalance)) : null, known: !!st };
}

// RegisterTrader allocates a 5,360-byte Trader PDA (~0.02788 SOL refundable rent + base tx fee).
export const REGISTER_MIN_LAMPORTS = 28_000_000;
export function phoenixRefusal(status, body, text = "") {
  const b = body && typeof body === "object" ? body : {};
  const nested = b.error && typeof b.error === "object" ? [b.error.code, b.error.message] : [];
  const parts = [b.error, ...nested, b.message, b.detail, b.reason].filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
  const said = [...new Set(parts)].join(": ") || String(text || "").replace(/<[^>]*>/g, " ").trim();
  const line = said.replace(/[A-Za-z0-9+/=]{80,}/g, "…").replace(/\s+/g, " ").slice(0, 200);
  return (line || "no reason given") + (status ? ` (HTTP ${status})` : "");
}
const shortAuthority = (a) => (typeof a === "string" && a.length > 10 ? a.slice(0, 4) + "…" + a.slice(-4) : "?");

export function checkRegisterBalance(walletLamports) {
  if (!Number.isFinite(walletLamports)) return { ok: true };
  const bal = Math.max(0, Math.floor(walletLamports));
  if (bal >= REGISTER_MIN_LAMPORTS) return { ok: true };
  const have = (bal / 1e9).toFixed(4);
  return {
    ok: false,
    code: "low-sol-register",
    message: `Activating your Margin account needs ~0.029 SOL in your wallet for refundable account rent (you have ${have} SOL).`,
  };
}

export { exitProblem, units, reasonOf, parseLamportShortfall, solDepositPlan, ixClient, build, parseSourceIps, isolatedLiquidation, pickIsolatedSlot, isFlightFeeFailure, matchesCollateralAsset, needsAuthorityReclaim, sideOf, snapToTick, usdTickOfMarket, computeMarketPriceLimit, isMissingTraderAccount };

/** The lane: a JSON-RPC body passed to the endpoints in turn, from the last one that answered; a 429 (as a status or
 * in the body), a 5xx, a timeout or a refused connection moves on to the next. When every endpoint is busy it waits
 * and goes round again (four rounds). At most LANE_AT_ONCE requests are out at a time: the venue's client, loading
 * the exchange from the chain when Phoenix's API is rate-limited, asks for ~150 accounts at once, and every public
 * endpoint (our node too) answers such a burst with 429s (seen on the standby, 2026-11-16). */
const LANE_AT_ONCE = 6;
let laneOut = 0;
const laneWait = [];
async function laneSlot() { if (laneOut < LANE_AT_ONCE) { laneOut++; return; } await new Promise((ok) => laneWait.push(ok)); laneOut++; }
function laneFree() { laneOut--; const next = laneWait.shift(); if (next) next(); }
const busyBody = (text) => /"code":\s*(429|-32005)|rate.?limit|too many requests/i.test(text.slice(0, 400));
async function lanePass(raw) {
  await laneSlot();
  try {
    let last = null;
    for (let round = 0; round < 4; round++) {
      for (let k = 0; k < rpcs.length; k++) {
        const idx = (rpcAt + k) % rpcs.length;
        try {
          const r = await fetch(rpcs[idx], { method: "POST", headers: { "content-type": "application/json" }, body: raw, signal: AbortSignal.timeout(10000) });
          const text = await r.text();
          if (r.status === 429 || r.status >= 500 || busyBody(text)) { last = "busy " + r.status; continue; }
          rpcAt = idx;
          return { status: r.status, text };
        } catch (e) { last = String(e?.message || e); }
      }
      await new Promise((ok) => setTimeout(ok, 400 * (round + 1)));
    }
    return { status: 503, text: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32005, message: "every RPC lane is busy: " + last } }) };
  } finally { laneFree(); }
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/ready") {
    // A listening HTTP socket can still be waiting for Phoenix exchange metadata.
    let timer;
    try {
      await Promise.race([venueReady(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Venue metadata is loading")), 2500);
      })]);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ ready: true }));
    } catch {
      res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ ready: false, reason: "venue_metadata" }));
    } finally { clearTimeout(timer); }
    return;
  }
  if (req.method === "POST" && req.url === "/rpc") {
    const parts = [];
    for await (const c of req) parts.push(c);
    const out = await lanePass(Buffer.concat(parts).toString());
    res.writeHead(out.status, { "content-type": "application/json" });
    res.end(out.text);
    return;
  }
  if (req.method !== "POST" || req.url !== "/tx") {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, message: "Not found" }));
    return;
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) { res.writeHead(413, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: false, message: "Request too large" })); return; }
    chunks.push(c);
  }
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { body = {}; }
  const t0 = Date.now();
  try {
    const out = await build(body);
    res.writeHead(out.ok ? 200 : 400, { "content-type": "application/json", "cache-control": "no-store", "x-relay-ms": String(Date.now() - t0) });
    res.end(JSON.stringify(out));
  } catch (error) {
    if (error?.network) {
      res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: false, code: "network", message: "The Solana network is not answering right now. Try again in a few seconds." }));
      return;
    }
    if (error?.simulated) {
      res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({
        ok: false,
        code: error.code || "rejected",
        ...(error.haveLamports != null ? { haveLamports: error.haveLamports, needLamports: error.needLamports } : {}),
        message: error.message,
      }));
      return;
    }
    console.error("order prepare failed", error?.message || error);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, message: "Could not prepare this order." }));
  }
});

/**
 * Size one-click session key funding against the wallet's real SOL balance so a trader with 0.004-0.015 SOL
 * can still arm one-click, and a trader whose SOL sits inside Phoenix gets an actionable fallback to wallet signing.
 */
export function sessionFundingLamports(requested, walletLamports) {
  const req = Math.max(0, Math.floor(Number(requested) || 0));
  if (req === 0) return { ok: true, lamports: 0 };
  const bal = Math.max(0, Math.floor(Number(walletLamports) || 0));
  const keepInWallet = 1_500_000;
  const minSession = 1_500_000;
  const available = bal - keepInWallet;
  if (available >= minSession) return { ok: true, lamports: Math.min(req, available) };
  const have = (bal / 1e9).toFixed(4);
  const need = ((keepInWallet + minSession) / 1e9).toFixed(4);
  return {
    ok: false,
    code: "low-sol-session",
    message: `Your wallet has ${have} SOL for fees (one-click needs ${need} SOL). You can trade now with wallet approval, or withdraw SOL from Phoenix.`,
  };
}

if (process.env.RELAY_NO_LISTEN !== "1") {
  server.listen(port, "127.0.0.1", () => {
    console.log("order service on 127.0.0.1:" + port);
    void venueReady().catch(() => console.warn("[relay] Phoenix metadata pending; readiness will retry"));
    // Proactive zero-wait background keepers: blockhash, mark prices, baseline priority fees, and Phoenix ALT.
    const warmBaseline = () => {
      void refreshBlockhash().catch(() => undefined);
      void finalizedBlockhash().catch(() => undefined);
      void refreshServerMarks().catch(() => undefined);
      void cachedPhoenixAlts().catch(() => undefined);
      void refreshSponsorBalance().catch(() => undefined);
      void computePriorityFee([PHOENIX_PROGRAM], "standard").then((fee) => feeCache.set("standard:global", { at: Date.now(), fee })).catch(() => undefined);
      void computePriorityFee([PHOENIX_PROGRAM], "fast").then((fee) => feeCache.set("fast:global", { at: Date.now(), fee })).catch(() => undefined);
    };
    warmBaseline();
    setInterval(() => { void refreshBlockhash().catch(() => undefined); }, 800).unref?.();
    setInterval(() => { void refreshServerMarks().catch(() => undefined); }, 1500).unref?.();
    setInterval(() => { void refreshSponsorBalance().catch(() => undefined); }, 15_000).unref?.();
    setInterval(() => {
      void computePriorityFee([PHOENIX_PROGRAM], "standard").then((fee) => feeCache.set("standard:global", { at: Date.now(), fee })).catch(() => undefined);
      void computePriorityFee([PHOENIX_PROGRAM], "fast").then((fee) => feeCache.set("fast:global", { at: Date.now(), fee })).catch(() => undefined);
    }, 3000).unref?.();
  });
}
