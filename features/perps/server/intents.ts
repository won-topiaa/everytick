import "server-only";
import { createPublicKey, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PublicKey } from "@solana/web3.js";
import {
  MAX_INTENTS_PER_WALLET,
  canonicalIntentActionMessage,
  canonicalIntentPermitMessage,
  isIntentOrderId,
  makeIntentId,
  type IntentPermit,
  type PerpIntent,
  type PositionExitIntent,
} from "../model/intents";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const STORE_PATH = path.join(DATA_DIR, "perp-intents.json");
const MAX_WALLETS = 5000;
const TTL_MS = 30 * 86_400_000;

interface WalletIntentBucket {
  intents: PerpIntent[];
  exits: PositionExitIntent[];
  permits: Record<string, { expiresAt: number; ownerSignature: string }>;
  updatedAt: number;
}

const memoryStore = new Map<string, WalletIntentBucket>();
const onChainDelegateCache = new Map<string, { at: number; signer: string | null }>();
let loaded = false;
let saveTimer: NodeJS.Timeout | null = null;

function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(STORE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, "utf8")) as Record<string, WalletIntentBucket>;
    const cutoff = Date.now() - TTL_MS;
    for (const [owner, bucket] of Object.entries(raw || {})) {
      if (!bucket || typeof bucket !== "object" || (bucket.updatedAt || 0) < cutoff) continue;
      memoryStore.set(owner, {
        intents: Array.isArray(bucket.intents) ? bucket.intents.slice(0, MAX_INTENTS_PER_WALLET) : [],
        exits: Array.isArray(bucket.exits) ? bucket.exits.slice(0, 64) : [],
        permits: bucket.permits && typeof bucket.permits === "object" ? bucket.permits : {},
        updatedAt: Number(bucket.updatedAt) || Date.now(),
      });
    }
  } catch {
    /* start clean if file missing or corrupt */
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      if (memoryStore.size > MAX_WALLETS) {
        const sorted = [...memoryStore.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
        for (const [k] of sorted.slice(0, memoryStore.size - MAX_WALLETS)) memoryStore.delete(k);
      }
      const obj: Record<string, WalletIntentBucket> = {};
      for (const [k, v] of memoryStore.entries()) {
        if (v.intents.length || v.exits.length || Object.keys(v.permits).length) obj[k] = v;
      }
      const tmp = STORE_PATH + ".tmp";
      fs.writeFile(tmp, JSON.stringify(obj), "utf8", (err) => {
        if (!err) fs.rename(tmp, STORE_PATH, () => undefined);
      });
    } catch {
      /* ignore persistence error */
    }
  }, 400);
  saveTimer.unref?.();
}

export function verifySolanaEd25519(pubkeyBase58: string, message: string, sigBase64: string): boolean {
  try {
    const rawPub = Buffer.from(new PublicKey(pubkeyBase58).toBytes());
    if (rawPub.length !== 32) return false;
    const sig = Buffer.from(sigBase64, "base64");
    if (sig.length !== 64) return false;
    const keyObj = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, rawPub]),
      format: "der",
      type: "spki",
    });
    return verify(null, Buffer.from(message, "utf8"), keyObj, sig);
  } catch {
    return false;
  }
}

async function resolveOnChainDelegate(owner: string): Promise<string | null> {
  const hit = onChainDelegateCache.get(owner);
  if (hit && Date.now() - hit.at < 20_000) return hit.signer;
  const webUrl = (process.env.WEB_URL || "http://127.0.0.1:" + (process.env.PORT || "3110")).replace(/\/$/, "");
  try {
    const r = await fetch(`${webUrl}/api/live/account/one-click?authority=${encodeURIComponent(owner)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    });
    if (!r.ok) return hit?.signer ?? null;
    const j = (await r.json().catch(() => null)) as { signer?: string | null } | null;
    const signer = typeof j?.signer === "string" ? j.signer : null;
    if (onChainDelegateCache.size > 2000) onChainDelegateCache.clear();
    onChainDelegateCache.set(owner, { at: Date.now(), signer });
    return signer;
  } catch {
    return hit?.signer ?? null;
  }
}

function getBucket(owner: string): WalletIntentBucket {
  ensureLoaded();
  let b = memoryStore.get(owner);
  if (!b) {
    b = { intents: [], exits: [], permits: {}, updatedAt: Date.now() };
    memoryStore.set(owner, b);
  }
  return b;
}

export function readWalletIntents(owner: string): { intents: PerpIntent[]; exits: PositionExitIntent[]; updatedAt: number } {
  ensureLoaded();
  const b = memoryStore.get(owner);
  if (!b) return { intents: [], exits: [], updatedAt: 0 };
  return { intents: b.intents, exits: b.exits, updatedAt: b.updatedAt };
}

function sanitizeIntent(owner: string, raw: Partial<PerpIntent>, now: number): PerpIntent | null {
  const symbol = String(raw.symbol || "").trim().toUpperCase();
  const side = raw.side === "short" ? "short" : raw.side === "long" ? "long" : null;
  const kind = raw.kind === "stop" ? "stop" : "limit";
  const price = Number(raw.price);
  const size = Number(raw.size);
  if (!symbol || symbol.length > 20 || !side || !(Number.isFinite(price) && price > 0) || !(Number.isFinite(size) && size > 0)) {
    return null;
  }
  const id = typeof raw.id === "string" && isIntentOrderId(raw.id) && raw.id.length <= 48 ? raw.id : makeIntentId(now);
  const leverage = Math.max(1, Math.min(125, Number(raw.leverage) || 10));
  const tp = raw.tp != null && Number.isFinite(Number(raw.tp)) && Number(raw.tp) > 0 ? Number(raw.tp) : null;
  const sl = raw.sl != null && Number.isFinite(Number(raw.sl)) && Number(raw.sl) > 0 ? Number(raw.sl) : null;
  return {
    id,
    owner,
    symbol,
    side,
    kind,
    price,
    size,
    sizeUsd: Number.isFinite(Number(raw.sizeUsd)) && Number(raw.sizeUsd) > 0 ? Number(raw.sizeUsd) : price * size,
    leverage,
    margin: raw.margin === "isolated" ? "isolated" : "cross",
    sub: Math.max(0, Math.min(100, Math.floor(Number(raw.sub) || 0))),
    reduceOnly: Boolean(raw.reduceOnly),
    tp,
    sl,
    slippageBps: Math.max(10, Math.min(500, Math.round(Number(raw.slippageBps) || 50))),
    source: raw.source,
    createdAt: Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now,
    updatedAt: now,
  };
}

export async function applySignedIntentMutation(payload: {
  owner: string;
  ts: number;
  delegatePub: string;
  signature: string;
  permit?: IntentPermit | null;
  action: Record<string, unknown>;
}): Promise<{ ok: boolean; error?: string; intents?: PerpIntent[]; exits?: PositionExitIntent[]; updatedAt?: number }> {
  let owner: string;
  let delegatePub: string;
  try {
    owner = new PublicKey(String(payload.owner || "")).toBase58();
    delegatePub = new PublicKey(String(payload.delegatePub || "")).toBase58();
  } catch {
    return { ok: false, error: "Invalid wallet or delegate key." };
  }
  const now = Date.now();
  const ts = Number(payload.ts);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 120_000) {
    return { ok: false, error: "Intent signature timestamp expired." };
  }
  if (!payload.action || typeof payload.action !== "object") {
    return { ok: false, error: "Missing intent action." };
  }

  const bucket = getBucket(owner);
  let authorized = false;

  if (delegatePub === owner) {
    authorized = true;
  } else if (payload.permit && payload.permit.owner === owner && payload.permit.delegatePub === delegatePub) {
    const exp = Number(payload.permit.expiresAt);
    if (Number.isFinite(exp) && exp > now && exp <= now + 14 * 86_400_000) {
      const permitMsg = canonicalIntentPermitMessage(owner, delegatePub, exp);
      if (verifySolanaEd25519(owner, permitMsg, String(payload.permit.ownerSignature || ""))) {
        bucket.permits[delegatePub] = { expiresAt: exp, ownerSignature: payload.permit.ownerSignature };
        authorized = true;
      }
    }
  } else if (bucket.permits[delegatePub] && bucket.permits[delegatePub].expiresAt > now) {
    authorized = true;
  }

  if (!authorized) {
    const onChainSigner = await resolveOnChainDelegate(owner);
    if (onChainSigner && onChainSigner === delegatePub) {
      authorized = true;
    }
  }
  if (!authorized) {
    return { ok: false, error: "Unauthorized intent delegate." };
  }

  const actionJson = JSON.stringify(payload.action);
  const reqMsg = canonicalIntentActionMessage(owner, ts, actionJson);
  if (!verifySolanaEd25519(delegatePub, reqMsg, String(payload.signature || ""))) {
    return { ok: false, error: "Invalid intent signature." };
  }

  const act = payload.action;
  const type = String(act.type || "");

  if (type === "place") {
    const item = sanitizeIntent(owner, (act.intent || {}) as Partial<PerpIntent>, now);
    if (!item) return { ok: false, error: "Invalid intent parameters." };
    bucket.intents = [item, ...bucket.intents.filter((x) => x.id !== item.id)].slice(0, MAX_INTENTS_PER_WALLET);
  } else if (type === "placeBatch") {
    const list = Array.isArray(act.intents) ? act.intents : [];
    const valid = list.map((r) => sanitizeIntent(owner, (r || {}) as Partial<PerpIntent>, now)).filter((x): x is PerpIntent => x !== null);
    if (!valid.length) return { ok: false, error: "No valid intents in batch." };
    const newIds = new Set(valid.map((v) => v.id));
    bucket.intents = [...valid, ...bucket.intents.filter((x) => !newIds.has(x.id))].slice(0, MAX_INTENTS_PER_WALLET);
  } else if (type === "replace") {
    const id = String(act.id || "");
    const price = Number(act.price);
    const size = act.size != null ? Number(act.size) : undefined;
    const idx = bucket.intents.findIndex((x) => x.id === id);
    if (idx >= 0 && Number.isFinite(price) && price > 0) {
      const cur = bucket.intents[idx];
      const nextSize = size != null && Number.isFinite(size) && size > 0 ? size : cur.size;
      bucket.intents[idx] = { ...cur, price, size: nextSize, sizeUsd: price * nextSize, updatedAt: now };
    }
  } else if (type === "cancel") {
    const id = String(act.id || "");
    bucket.intents = bucket.intents.filter((x) => x.id !== id);
  } else if (type === "cancelAll") {
    const sym = typeof act.symbol === "string" && act.symbol ? act.symbol.toUpperCase() : null;
    const sub = typeof act.sub === "number" ? act.sub : null;
    bucket.intents = bucket.intents.filter((x) => {
      if (sym && x.symbol.toUpperCase() !== sym) return true;
      if (sub != null && x.sub !== sub) return true;
      return false;
    });
  } else if (type === "setExits") {
    const symbol = String(act.symbol || "").trim().toUpperCase();
    const sub = Math.max(0, Math.min(100, Math.floor(Number(act.sub) || 0)));
    const side = act.side === "short" ? "short" : "long";
    const tp = act.tp != null && Number.isFinite(Number(act.tp)) && Number(act.tp) > 0 ? Number(act.tp) : null;
    const sl = act.sl != null && Number.isFinite(Number(act.sl)) && Number(act.sl) > 0 ? Number(act.sl) : null;
    bucket.exits = bucket.exits.filter((e) => !(e.symbol === symbol && e.sub === sub));
    if (tp != null || sl != null) {
      bucket.exits.unshift({ owner, symbol, sub, side, tp, sl, updatedAt: now });
      bucket.exits = bucket.exits.slice(0, 64);
    }
  } else if (type === "clearExits") {
    const symbol = String(act.symbol || "").trim().toUpperCase();
    const sub = typeof act.sub === "number" ? act.sub : null;
    bucket.exits = bucket.exits.filter((e) => !(e.symbol === symbol && (sub == null || e.sub === sub)));
  } else if (type === "sync") {
    const rawIntents = Array.isArray(act.intents) ? act.intents : [];
    const rawExits = Array.isArray(act.exits) ? act.exits : [];
    bucket.intents = rawIntents
      .map((r) => sanitizeIntent(owner, (r || {}) as Partial<PerpIntent>, now))
      .filter((x): x is PerpIntent => x !== null)
      .slice(0, MAX_INTENTS_PER_WALLET);
    bucket.exits = rawExits
      .map((r): PositionExitIntent | null => {
        const e = (r || {}) as Partial<PositionExitIntent>;
        const symbol = String(e.symbol || "").trim().toUpperCase();
        if (!symbol) return null;
        const tp = e.tp != null && Number.isFinite(Number(e.tp)) && Number(e.tp) > 0 ? Number(e.tp) : null;
        const sl = e.sl != null && Number.isFinite(Number(e.sl)) && Number(e.sl) > 0 ? Number(e.sl) : null;
        if (tp == null && sl == null) return null;
        return {
          owner,
          symbol,
          sub: Math.max(0, Math.min(100, Math.floor(Number(e.sub) || 0))),
          side: e.side === "short" ? "short" : "long",
          tp,
          sl,
          updatedAt: Number(e.updatedAt) > 0 ? Number(e.updatedAt) : now,
        };
      })
      .filter((x): x is PositionExitIntent => x !== null)
      .slice(0, 64);
  } else {
    return { ok: false, error: "Unsupported intent action." };
  }

  bucket.updatedAt = now;
  scheduleSave();
  return { ok: true, intents: bucket.intents, exits: bucket.exits, updatedAt: bucket.updatedAt };
}
