import "server-only";
import { createCipheriv, createDecipheriv, createPublicKey, randomBytes, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  MAX_INTENTS_PER_WALLET,
  canonicalIntentActionMessage,
  canonicalIntentPermitMessage,
  isIntentOrderId,
  makeIntentId,
  type IntentFillNotice,
  type IntentKind,
  type IntentPermit,
  type PerpIntent,
  type PositionExitIntent,
  type TriggerBy,
} from "../model/intents";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const STORE_PATH = path.join(DATA_DIR, "perp-intents.json");
const MASTER_KEY_PATH = path.join(DATA_DIR, "intent-seal.key");
const MAX_WALLETS = 5000;
const TTL_MS = 30 * 86_400_000;

export interface SealedSession {
  pub: string;
  sealed: string;
  expiresAt: number;
}

export interface WalletIntentBucket {
  intents: PerpIntent[];
  exits: PositionExitIntent[];
  permits: Record<string, { expiresAt: number; ownerSignature: string }>;
  sealedSession?: SealedSession | null;
  events?: IntentFillNotice[];
  updatedAt: number;
}

const gStore = globalThis as unknown as {
  __etIntentMemory?: Map<string, WalletIntentBucket>;
  __etIntentLoaded?: boolean;
  __etIntentMasterKey?: Buffer;
  __etIntentChangeHooks?: Set<(symbols: string[]) => void>;
};

const memoryStore = (gStore.__etIntentMemory ??= new Map<string, WalletIntentBucket>());
const changeHooks = (gStore.__etIntentChangeHooks ??= new Set<(symbols: string[]) => void>());
const onChainDelegateCache = new Map<string, { at: number; signer: string | null }>();
let saveTimer: NodeJS.Timeout | null = null;

function getMasterKey(): Buffer {
  if (gStore.__etIntentMasterKey) return gStore.__etIntentMasterKey;
  const fromEnv = (process.env.MAKER_MASTER_KEY || process.env.INTENT_MASTER_KEY || "").trim();
  if (fromEnv) {
    const buf = Buffer.from(fromEnv, "base64");
    if (buf.length === 32) {
      gStore.__etIntentMasterKey = buf;
      return buf;
    }
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(MASTER_KEY_PATH)) {
      const buf = Buffer.from(fs.readFileSync(MASTER_KEY_PATH, "utf8").trim(), "base64");
      if (buf.length === 32) {
        gStore.__etIntentMasterKey = buf;
        return buf;
      }
    }
    const fresh = randomBytes(32);
    fs.writeFileSync(MASTER_KEY_PATH, fresh.toString("base64"), { mode: 0o600 });
    gStore.__etIntentMasterKey = fresh;
    return fresh;
  } catch {
    const ephemeral = randomBytes(32);
    gStore.__etIntentMasterKey = ephemeral;
    return ephemeral;
  }
}

export function sealSessionSecret(secretBytes: Uint8Array, owner: string): string {
  const key = getMasterKey();
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from("et-intent-session-v1:" + owner, "utf8"));
  const body = Buffer.concat([c.update(Buffer.from(secretBytes)), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}

export function openSessionKeypair(owner: string, sealedSession: SealedSession | null | undefined): Keypair | null {
  if (!sealedSession || sealedSession.expiresAt <= Date.now()) return null;
  try {
    const [v, iv, tag, body] = String(sealedSession.sealed).split(".");
    if (v !== "v1" || !iv || !tag || !body) return null;
    const d = createDecipheriv("aes-256-gcm", getMasterKey(), Buffer.from(iv, "base64"));
    d.setAAD(Buffer.from("et-intent-session-v1:" + owner, "utf8"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    const plain = Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]);
    if (plain.length !== 64) return null;
    const kp = Keypair.fromSecretKey(new Uint8Array(plain));
    return kp.publicKey.toBase58() === sealedSession.pub ? kp : null;
  } catch {
    return null;
  }
}

export function onIntentStoreChanged(fn: (symbols: string[]) => void): () => void {
  changeHooks.add(fn);
  return () => {
    changeHooks.delete(fn);
  };
}

function collectActiveSymbols(): string[] {
  const syms = new Set<string>();
  for (const b of memoryStore.values()) {
    for (const i of b.intents) syms.add(i.symbol.toUpperCase());
    for (const e of b.exits) syms.add(e.symbol.toUpperCase());
  }
  return [...syms];
}

function notifyHooks() {
  if (!changeHooks.size) return;
  const syms = collectActiveSymbols();
  for (const fn of changeHooks) {
    try {
      fn(syms);
    } catch {
      /* ignore listener error */
    }
  }
}

function ensureLoaded() {
  if (gStore.__etIntentLoaded) return;
  gStore.__etIntentLoaded = true;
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
        sealedSession:
          bucket.sealedSession && bucket.sealedSession.expiresAt > Date.now() ? bucket.sealedSession : null,
        events: Array.isArray(bucket.events) ? bucket.events.slice(0, 20) : [],
        updatedAt: Number(bucket.updatedAt) || Date.now(),
      });
    }
  } catch {
    /* start clean if file missing or corrupt */
  }
}

export function scheduleIntentSave() {
  notifyHooks();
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
        if (v.intents.length || v.exits.length || Object.keys(v.permits).length || (v.sealedSession && v.sealedSession.expiresAt > Date.now())) {
          obj[k] = v;
        }
      }
      const tmp = STORE_PATH + ".tmp";
      fs.writeFile(tmp, JSON.stringify(obj), "utf8", (err) => {
        if (!err) fs.rename(tmp, STORE_PATH, () => undefined);
      });
    } catch {
      /* ignore persistence error */
    }
  }, 350);
  saveTimer.unref?.();
}

export function allIntentBuckets(): IterableIterator<[string, WalletIntentBucket]> {
  ensureLoaded();
  return memoryStore.entries();
}

export function recordServerIntentEvent(owner: string, notice: Omit<IntentFillNotice, "id" | "at">) {
  ensureLoaded();
  const b = memoryStore.get(owner);
  if (!b) return;
  const now = Date.now();
  const item: IntentFillNotice = {
    id: `${now}-${Math.random().toString(16).slice(2, 8)}`,
    at: now,
    ...notice,
  };
  b.events = [item, ...(b.events || [])].slice(0, 20);
  b.updatedAt = now;
  scheduleIntentSave();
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
    b = { intents: [], exits: [], permits: {}, sealedSession: null, events: [], updatedAt: Date.now() };
    memoryStore.set(owner, b);
  }
  return b;
}

export function readWalletIntents(owner: string): {
  intents: PerpIntent[];
  exits: PositionExitIntent[];
  events: IntentFillNotice[];
  serverArmed: boolean;
  serverExpiresAt: number | null;
  updatedAt: number;
} {
  ensureLoaded();
  const b = memoryStore.get(owner);
  if (!b) return { intents: [], exits: [], events: [], serverArmed: false, serverExpiresAt: null, updatedAt: 0 };
  const armed = Boolean(b.sealedSession && b.sealedSession.expiresAt > Date.now());
  return {
    intents: b.intents,
    exits: b.exits,
    events: b.events || [],
    serverArmed: armed,
    serverExpiresAt: armed ? b.sealedSession!.expiresAt : null,
    updatedAt: b.updatedAt,
  };
}

const VALID_KINDS = new Set<IntentKind>(["limit", "stop", "stop-limit", "trailing"]);

function sanitizeIntent(owner: string, raw: Partial<PerpIntent>, now: number): PerpIntent | null {
  const symbol = String(raw.symbol || "").trim().toUpperCase();
  const side = raw.side === "short" ? "short" : raw.side === "long" ? "long" : null;
  const kind: IntentKind = VALID_KINDS.has(raw.kind as IntentKind) ? (raw.kind as IntentKind) : "limit";
  const price = Number(raw.price);
  const size = Number(raw.size);
  if (!symbol || symbol.length > 20 || !side || !(Number.isFinite(price) && price > 0) || !(Number.isFinite(size) && size > 0)) {
    return null;
  }
  const limitPrice =
    kind === "stop-limit" && raw.limitPrice != null && Number.isFinite(Number(raw.limitPrice)) && Number(raw.limitPrice) > 0
      ? Number(raw.limitPrice)
      : null;
  if (kind === "stop-limit" && !limitPrice) return null;
  const trailPct =
    kind === "trailing" && raw.trailPct != null && Number.isFinite(Number(raw.trailPct)) && Number(raw.trailPct) > 0
      ? Math.max(0.0005, Math.min(0.5, Number(raw.trailPct)))
      : null;
  const peakPrice =
    kind === "trailing" && raw.peakPrice != null && Number.isFinite(Number(raw.peakPrice)) && Number(raw.peakPrice) > 0
      ? Number(raw.peakPrice)
      : null;
  const triggerBy: TriggerBy = raw.triggerBy === "last" ? "last" : "mark";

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
    ...(limitPrice ? { limitPrice } : {}),
    ...(trailPct ? { trailPct } : {}),
    ...(peakPrice ? { peakPrice } : {}),
    triggerBy,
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
    eventCondition:
      raw.eventCondition &&
      typeof raw.eventCondition.marketId === "string" &&
      Number.isFinite(Number(raw.eventCondition.thresholdProb)) &&
      Number(raw.eventCondition.thresholdProb) > 0 &&
      Number(raw.eventCondition.thresholdProb) < 1
        ? {
            provider: raw.eventCondition.provider === "kalshi" ? "kalshi" : "polymarket",
            marketId: String(raw.eventCondition.marketId).slice(0, 120),
            title: String(raw.eventCondition.title || "").slice(0, 140),
            outcome: raw.eventCondition.outcome === "no" ? "no" : "yes",
            operator: raw.eventCondition.operator === "lte" ? "lte" : "gte",
            thresholdProb: Number(raw.eventCondition.thresholdProb),
          }
        : null,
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
  sessionBundle?: { secret: number[]; expiresAt: number } | null;
  action: Record<string, unknown>;
}): Promise<{
  ok: boolean;
  error?: string;
  intents?: PerpIntent[];
  exits?: PositionExitIntent[];
  serverArmed?: boolean;
  updatedAt?: number;
}> {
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
  let verifiedOnChainSession = false;

  const onChainSigner = await resolveOnChainDelegate(owner);
  if (onChainSigner && onChainSigner === delegatePub) {
    authorized = true;
    verifiedOnChainSession = true;
  } else if (delegatePub === owner) {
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
    return { ok: false, error: "Unauthorized intent delegate." };
  }

  const actionJson = JSON.stringify(payload.action);
  const reqMsg = canonicalIntentActionMessage(owner, ts, actionJson);
  if (!verifySolanaEd25519(delegatePub, reqMsg, String(payload.signature || ""))) {
    return { ok: false, error: "Invalid intent signature." };
  }

  // Seal non-custodial 1-Click Phoenix delegate key for 0.001s server-direct execution when verified on-chain
  if (verifiedOnChainSession && payload.sessionBundle && Array.isArray(payload.sessionBundle.secret) && payload.sessionBundle.secret.length === 64) {
    try {
      const kp = Keypair.fromSecretKey(Uint8Array.from(payload.sessionBundle.secret));
      // Match the 7-day client 1-Click session TTL so resting limits never silently drop back to the wallet after 25h
      const exp = Math.min(now + 7 * 86_400_000, Number(payload.sessionBundle.expiresAt) || now + 7 * 86_400_000);
      if (kp.publicKey.toBase58() === delegatePub && exp > now) {
        bucket.sealedSession = {
          pub: delegatePub,
          sealed: sealSessionSecret(kp.secretKey, owner),
          expiresAt: exp,
        };
      }
    } catch {
      /* ignore malformed bundle */
    }
  }

  const act = payload.action;
  const type = String(act.type || "");

  if (type === "armSession") {
    // Session sealed above; nothing else needed
  } else if (type === "disarmSession") {
    bucket.sealedSession = null;
  } else if (type === "place") {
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
      bucket.intents[idx] = {
        ...cur,
        price,
        ...(cur.kind === "trailing" ? { peakPrice: undefined } : {}),
        size: nextSize,
        sizeUsd: price * nextSize,
        updatedAt: now,
      };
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
    const slLimit = act.slLimit != null && Number.isFinite(Number(act.slLimit)) && Number(act.slLimit) > 0 ? Number(act.slLimit) : null;
    bucket.exits = bucket.exits.filter((e) => !(e.symbol === symbol && e.sub === sub));
    if (tp != null || sl != null) {
      bucket.exits.unshift({ owner, symbol, sub, side, tp, sl, ...(slLimit ? { slLimit } : {}), updatedAt: now });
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
        const slLimit = e.slLimit != null && Number.isFinite(Number(e.slLimit)) && Number(e.slLimit) > 0 ? Number(e.slLimit) : null;
        if (tp == null && sl == null) return null;
        return {
          owner,
          symbol,
          sub: Math.max(0, Math.min(100, Math.floor(Number(e.sub) || 0))),
          side: e.side === "short" ? "short" : "long",
          tp,
          sl,
          ...(slLimit ? { slLimit } : {}),
          updatedAt: Number(e.updatedAt) > 0 ? Number(e.updatedAt) : now,
        };
      })
      .filter((x): x is PositionExitIntent => x !== null)
      .slice(0, 64);
  } else {
    return { ok: false, error: "Unsupported intent action." };
  }

  bucket.updatedAt = now;
  scheduleIntentSave();
  return {
    ok: true,
    intents: bucket.intents,
    exits: bucket.exits,
    serverArmed: Boolean(bucket.sealedSession && bucket.sealedSession.expiresAt > now),
    updatedAt: bucket.updatedAt,
  };
}
