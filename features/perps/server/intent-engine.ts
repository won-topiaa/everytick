import "server-only";
import { Transaction } from "@solana/web3.js";
import { parseAccount, type Pos } from "../model/account";
import {
  exitExecutionPlan,
  shouldTriggerExit,
  shouldTriggerIntent,
  type PerpIntent,
  type PositionExitIntent,
} from "../model/intents";
import { minOrderBaseFor } from "../model/ticketsize";
import { ROLE } from "../../../lib/server/role";
import {
  allIntentBuckets,
  onIntentStoreChanged,
  openSessionKeypair,
  recordServerIntentEvent,
  scheduleIntentSave,
  type WalletIntentBucket,
} from "./intents";
import { live } from "./live";
import { sender } from "./sender";
import { traderSnapshot } from "./traderchain";
import { BASKETS, basketBySymbol, composeBasketBook, composeBasketRow, isBasketSymbol } from "../model/baskets";
import { buildBasketOpenTxs } from "./basket-exec";
import { getPredictEvents } from "../../predict/server/events";

const RELAY_URL = (process.env.RELAY_URL || "http://127.0.0.1:" + (process.env.RELAY_PORT || "8791")).replace(/\/$/, "");
const WEB_URL = (process.env.WEB_URL || "http://127.0.0.1:" + (process.env.PORT || "3110")).replace(/\/$/, "");

const gEngine = globalThis as unknown as {
  __etIntentEngineStarted?: boolean;
};

const inFlight = new Set<string>();
const cooldownUntil = new Map<string, number>();
const accountSnapCache = new Map<string, { at: number; positions: Pos[] }>();

async function readCrossPositions(owner: string, fresh = false): Promise<Pos[]> {
  const hit = accountSnapCache.get(owner);
  if (!fresh && hit && Date.now() - hit.at < 2000) return hit.positions;
  // Direct in-process chain snapshot (~1ms local Agave RPC read, skipping loopback HTTP + JSON serialization)
  try {
    const chain = await traderSnapshot(owner, fresh);
    if (chain && !chain.splines) {
      const markets = live().list();
      const parsed = parseAccount(
        {
          open: true,
          exists: chain.snapshot.subaccounts.length > 0,
          state: chain,
          decimals: Object.fromEntries(markets.map((m) => [m.symbol, m.baseLotsDecimals])),
        },
        markets,
      );
      accountSnapCache.set(owner, { at: Date.now(), positions: parsed.positions });
      if (accountSnapCache.size > 1000) accountSnapCache.clear();
      return parsed.positions;
    }
  } catch {
    /* fall through to HTTP route for spline makers or transient RPC hiccup */
  }
  try {
    const r = await fetch(`${WEB_URL}/api/live/account?authority=${encodeURIComponent(owner)}${fresh ? "&fresh=1" : ""}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) return hit?.positions ?? [];
    const j = await r.json();
    const parsed = parseAccount(j, live().list());
    accountSnapCache.set(owner, { at: Date.now(), positions: parsed.positions });
    if (accountSnapCache.size > 1000) accountSnapCache.clear();
    return parsed.positions;
  } catch {
    return hit?.positions ?? [];
  }
}

async function signAndDispatchRelayOrder(
  owner: string,
  bucket: WalletIntentBucket,
  relayBody: Record<string, unknown>,
): Promise<{ ok: boolean; sig?: string; reason?: string }> {
  const kp = openSessionKeypair(owner, bucket.sealedSession);
  if (!kp) return { ok: false, reason: "no-session" };
  try {
    const r = await fetch(`${RELAY_URL}/tx`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authority: owner,
        positionAuthority: kp.publicKey.toBase58(),
        feePayer: kp.publicKey.toBase58(),
        fast: true,
        speed: "fast",
        ...relayBody,
      }),
      signal: AbortSignal.timeout(4500),
    });
    const j = (await r.json().catch(() => null)) as { ok?: boolean; tx?: string; code?: string; message?: string } | null;
    if (!r.ok || !j?.ok || !j.tx) {
      if (j?.code === "session-low-sol") {
        // Retry once allowing isolated gas sponsor to cover session fee if configured
        const r2 = await fetch(`${RELAY_URL}/tx`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            authority: owner,
            positionAuthority: kp.publicKey.toBase58(),
            feePayer: kp.publicKey.toBase58(),
            gasless: true,
            speed: "fast",
            ...relayBody,
          }),
          signal: AbortSignal.timeout(4500),
        });
        const j2 = (await r2.json().catch(() => null)) as { ok?: boolean; tx?: string; message?: string } | null;
        if (!r2.ok || !j2?.ok || !j2.tx) return { ok: false, reason: j2?.message || j?.message || "relay-rejected" };
        j.tx = j2.tx;
      } else {
        return { ok: false, reason: j?.message || "relay-rejected" };
      }
    }

    const tx = Transaction.from(Buffer.from(j.tx, "base64"));
    const presigned = tx.signatures
      .filter((s) => s.signature && s.signature.some((b) => b !== 0))
      .map((s) => ({ pubkey: s.publicKey, sig: Buffer.from(s.signature!) }));
    tx.partialSign(kp);
    for (const prev of presigned) {
      const slot = tx.signatures.find((s) => s.publicKey.equals(prev.pubkey));
      if (slot && (!slot.signature || slot.signature.every((b) => b === 0))) {
        slot.signature = prev.sig;
      }
    }
    if (tx.signatures.some((s) => !s.signature || s.signature.every((b) => b === 0))) {
      return { ok: false, reason: "requires-wallet-signature" };
    }
    const wireB64 = tx.serialize().toString("base64");
    const rec = sender().submit(wireB64);
    return { ok: true, sig: rec.sig };
  } catch (e) {
    return { ok: false, reason: String((e as Error)?.message || e) };
  }
}

async function handleServerIntentTrigger(
  owner: string,
  bucket: WalletIntentBucket,
  intent: PerpIntent,
  mark: number,
) {
  if (isBasketSymbol(intent.symbol)) {
    const kp = openSessionKeypair(owner, bucket.sealedSession);
    if (!kp) return false;
    const built = await buildBasketOpenTxs({
      wallet: owner,
      symbol: intent.symbol,
      side: intent.side,
      sizeUsd: intent.sizeUsd > 0 ? intent.sizeUsd : intent.size * mark,
      leverage: intent.leverage,
      margin: intent.margin,
      slippageBps: intent.slippageBps || 80,
      positionAuthority: kp.publicKey.toBase58(),
      feePayer: kp.publicKey.toBase58(),
    });
    if (!built.ok || !built.legs.length) return false;
    const signedB64: string[] = [];
    for (const leg of built.legs) {
      const tx = Transaction.from(Buffer.from(leg.tx, "base64"));
      try {
        tx.partialSign(kp);
      } catch {
        return false;
      }
      // Every required signature must be filled by the delegated session key; never broadcast partially signed legs
      // or record a false "filled" event when an isolated/owner-only leg requires the wallet owner.
      const missingSig = tx.signatures.some((s) => !s.signature || s.signature.every((b) => b === 0));
      if (missingSig) return false;
      signedB64.push(tx.serialize().toString("base64"));
    }
    let firstSig: string | undefined;
    for (const wire of signedB64) {
      const rec = sender().submit(wire);
      if (!firstSig) firstSig = rec.sig;
    }
    bucket.intents = bucket.intents.filter((x) => x.id !== intent.id);
    accountSnapCache.delete(owner);
    recordServerIntentEvent(owner, {
      symbol: intent.symbol,
      title: `${intent.symbol} basket ${intent.kind} filled`,
      body: `${intent.side === "long" ? "Long" : "Short"} ${built.legs.length} legs · $${built.totalUsd.toFixed(0)}`,
      sig: firstSig,
    });
    return true;
  }

  const hub = live();
  const mkt = hub.markets.get(intent.symbol);
  const minLot = minOrderBaseFor(mkt?.baseLotsDecimals);
  if (minLot > 0 && intent.size + 1e-12 < minLot) return false;
  const slipFrac = Math.max(0.002, Math.min(0.05, intent.slippageBps / 10_000));
  const liveBook = hub.books.get(intent.symbol);
  const touchPx = intent.side === "long" ? liveBook?.asks?.[0]?.[0] : liveBook?.bids?.[0]?.[0];

  let relayBody: Record<string, unknown>;
  if (intent.kind === "stop-limit" && intent.limitPrice && intent.limitPrice > 0) {
    // CEX Stop-Limit: once trigger fires, rest/fill strictly at `limitPrice` (never worse!)
    relayBody = {
      kind: "limit",
      tif: "gtc",
      price: intent.limitPrice,
      symbol: intent.symbol,
      side: intent.side,
      quantity: intent.size,
      reduceOnly: intent.reduceOnly,
      mark,
      margin: "cross",
      leverage: intent.leverage,
      subaccount: 0,
    };
  } else if (intent.kind === "limit") {
    if (intent.reduceOnly) {
      relayBody = {
        kind: "limit",
        tif: "gtc",
        price: intent.price,
        symbol: intent.symbol,
        side: intent.side,
        quantity: intent.size,
        reduceOnly: true,
        mark,
        margin: "cross",
        subaccount: 0,
      };
    } else {
      const boundPx = intent.side === "long" ? intent.price * (1 + slipFrac * 0.5) : intent.price * (1 - slipFrac * 0.5);
      relayBody = {
        kind: "limit",
        tif: "ioc",
        price: boundPx,
        symbol: intent.symbol,
        side: intent.side,
        quantity: intent.size,
        slippage: slipFrac,
        reduceOnly: false,
        mark,
        margin: "cross",
        leverage: intent.leverage,
        subaccount: 0,
      };
    }
  } else {
    // `stop` (Stop Market) or `trailing` (Trailing Stop Market)
    relayBody = {
      kind: "market",
      symbol: intent.symbol,
      side: intent.side,
      quantity: intent.size,
      slippage: Math.max(slipFrac, 0.02),
      ...(touchPx && touchPx > 0 ? { touchPrice: touchPx } : {}),
      reduceOnly: intent.reduceOnly,
      mark,
      margin: "cross",
      leverage: intent.leverage,
      subaccount: 0,
    };
  }

  const res = await signAndDispatchRelayOrder(owner, bucket, relayBody);
  if (!res.ok) return false;

  bucket.intents = bucket.intents.filter((x) => x.id !== intent.id);
  if (!intent.reduceOnly && (intent.tp != null || intent.sl != null)) {
    bucket.exits = [
      {
        owner,
        symbol: intent.symbol,
        sub: 0,
        side: intent.side,
        tp: intent.tp,
        sl: intent.sl,
        updatedAt: Date.now(),
      },
      ...bucket.exits.filter((e) => !(e.symbol === intent.symbol && e.sub === 0)),
    ];
  }
  accountSnapCache.delete(owner);
  const label =
    intent.kind === "stop-limit"
      ? "Stop-limit triggered"
      : intent.kind === "trailing"
        ? "Trailing stop filled"
        : intent.kind === "stop"
          ? "Stop order filled"
          : "Limit order filled";
  recordServerIntentEvent(owner, {
    symbol: intent.symbol,
    title: `${intent.symbol} ${label.toLowerCase()}`,
    body: `${intent.side === "long" ? "Long" : "Short"} ${intent.size} ${intent.symbol}`,
    sig: res.sig,
  });
  return true;
}

async function handleServerExitTrigger(
  owner: string,
  bucket: WalletIntentBucket,
  exit: PositionExitIntent,
  hit: "tp" | "sl",
  mark: number,
) {
  const positions = await readCrossPositions(owner, true);
  const pos = positions.find((p) => p.symbol.toUpperCase() === exit.symbol && p.sub === 0 && p.side === exit.side);
  if (!pos || !(Math.abs(pos.size) > 0)) return false;

  const plan = exitExecutionPlan(hit, exit);
  const closeSide = pos.side === "long" ? "short" : "long";
  const closeBook = live().books.get(pos.symbol);
  const closeTouch = closeSide === "long" ? closeBook?.asks?.[0]?.[0] : closeBook?.bids?.[0]?.[0];
  const res = await signAndDispatchRelayOrder(owner, bucket, {
    kind: plan.kind,
    ...(plan.price ? { price: plan.price, tif: plan.tif } : {}),
    ...(plan.kind === "market" && closeTouch && closeTouch > 0 ? { touchPrice: closeTouch } : {}),
    symbol: pos.symbol,
    side: closeSide,
    quantity: Math.abs(pos.size),
    slippage: plan.slippage,
    reduceOnly: true,
    mark,
    subaccount: 0,
  });
  if (!res.ok) return false;

  const remTp = hit === "tp" ? null : exit.tp;
  const remSl = hit === "sl" ? null : exit.sl;
  bucket.exits = bucket.exits.filter((e) => !(e.symbol === exit.symbol && e.sub === exit.sub));
  if (remTp != null || remSl != null) {
    bucket.exits.unshift({ ...exit, tp: remTp, sl: remSl, updatedAt: Date.now() });
  }
  accountSnapCache.delete(owner);
  recordServerIntentEvent(owner, {
    symbol: pos.symbol,
    title: hit === "tp" ? `${pos.symbol} take-profit limit sent` : `${pos.symbol} stop-loss triggered`,
    body: hit === "tp" && plan.price ? `Reduce-only limit @ ${plan.price}` : "Closed at market",
    sig: res.sig,
  });
  return true;
}

function evaluateSymbolTick(symbol: string) {
  if (process.env.ET_STANDBY === "1" || ROLE === "worker") return;
  const hub = live();
  const bDef = basketBySymbol(symbol);
  const row = bDef ? composeBasketRow(bDef, hub.markets) : hub.markets.get(symbol);
  const mark = row?.mark ?? row?.mid ?? null;
  if (!(mark != null && mark > 0)) return;
  const book = bDef ? composeBasketBook(bDef, hub.markets, hub.books) : hub.books.get(symbol);
  const bid = book?.bids?.[0]?.[0] ?? null;
  const ask = book?.asks?.[0]?.[0] ?? null;
  const last = bDef ? mark : (hub.trades.get(symbol)?.[0]?.price ?? mark);
  const snap = { mark, bid, ask, last };
  const now = Date.now();

  let dirty = false;
  for (const [owner, bucket] of allIntentBuckets()) {
    const sessionAlive = Boolean(bucket.sealedSession && bucket.sealedSession.expiresAt > now);

    // 1. Update trailing peaks for ALL wallets (even without server session) and execute for server-armed wallets
    for (let i = 0; i < bucket.intents.length; i++) {
      const intent = bucket.intents[i];
      if (intent.symbol !== symbol) continue;
      if (intent.eventCondition) continue;
      const check = shouldTriggerIntent(intent, snap);
      if (
        intent.kind === "trailing" &&
        check.updatedPeak != null &&
        check.updatedPrice != null &&
        (intent.peakPrice !== check.updatedPeak || Math.abs(intent.price - check.updatedPrice) > 1e-9)
      ) {
        bucket.intents[i] = {
          ...intent,
          peakPrice: check.updatedPeak,
          price: check.updatedPrice,
          updatedAt: now,
        };
        dirty = true;
      }
      if (!check.triggered || !sessionAlive || intent.margin !== "cross" || intent.sub !== 0) continue;
      const lockKey = `ord:${owner}:${intent.id}`;
      if (inFlight.has(lockKey) || (cooldownUntil.get(lockKey) ?? 0) > now) continue;
      inFlight.add(lockKey);
      void handleServerIntentTrigger(owner, bucket, bucket.intents[i], mark)
        .then((ok) => {
          if (!ok) cooldownUntil.set(lockKey, Date.now() + 8000);
        })
        .finally(() => {
          inFlight.delete(lockKey);
        });
    }

    // 2. Evaluate position TP (Reduce-Only Limit) & SL (Market) exits
    if (sessionAlive) {
      for (const exit of bucket.exits) {
        if (exit.symbol !== symbol || exit.sub !== 0) continue;
        const hit = shouldTriggerExit(exit, mark);
        if (!hit) continue;
        const lockKey = `exit:${owner}:${symbol}:${hit}`;
        if (inFlight.has(lockKey) || (cooldownUntil.get(lockKey) ?? 0) > now) continue;
        inFlight.add(lockKey);
        void handleServerExitTrigger(owner, bucket, exit, hit, mark)
          .then((ok) => {
            if (!ok) cooldownUntil.set(lockKey, Date.now() + 8000);
          })
          .finally(() => {
            inFlight.delete(lockKey);
          });
      }
    }
  }
  if (dirty) scheduleIntentSave();
}

export function startServerIntentEngine() {
  if (gEngine.__etIntentEngineStarted || ROLE === "worker" || process.env.ET_STANDBY === "1") return;
  gEngine.__etIntentEngineStarted = true;

  const hub = live();
  const syncSubscriptions = (symbols: string[]) => {
    for (const s of symbols) {
      const bDef = basketBySymbol(s);
      if (bDef) {
        for (const leg of bDef.legs) hub.watchSymbol(leg.symbol);
      } else {
        hub.watchSymbol(s);
      }
    }
  };

  // Subscribe all existing active symbols immediately and whenever intents change
  const initialSyms = new Set<string>();
  for (const [, b] of allIntentBuckets()) {
    for (const i of b.intents) initialSyms.add(i.symbol);
    for (const e of b.exits) initialSyms.add(e.symbol);
  }
  syncSubscriptions([...initialSyms]);
  onIntentStoreChanged(syncSubscriptions);

  // Sub-millisecond direct hook on every Phoenix WebSocket price / orderbook tick
  hub.onTick((symbol) => {
    evaluateSymbolTick(symbol);
    for (const b of BASKETS) {
      if (b.legs.some((l) => l.symbol === symbol)) evaluateSymbolTick(b.symbol);
    }
  });

  // Live prediction-market probability watcher for Event-Conditioned Perp Intents (runs only when active)
  setInterval(() => {
    const now = Date.now();
    const active: { owner: string; bucket: WalletIntentBucket; intent: PerpIntent }[] = [];
    for (const [owner, bucket] of allIntentBuckets()) {
      const sessionAlive = !!bucket.sealedSession && bucket.sealedSession.expiresAt > now;
      if (!sessionAlive) continue;
      for (const intent of bucket.intents) {
        if (intent.eventCondition && intent.margin === "cross" && intent.sub === 0) {
          active.push({ owner, bucket, intent });
        }
      }
    }
    if (!active.length) return;
    void (async () => {
      const providers = Array.from(new Set(active.map((a) => a.intent.eventCondition!.provider)));
      const probs = new Map<string, { yes: number; no: number }>();
      for (const prov of providers) {
        try {
          const { events } = await getPredictEvents(prov, "trending");
          for (const ev of events) {
            for (const m of ev.markets) {
              if (m.yes > 0 && m.yes < 1) probs.set(prov + ":" + m.id, { yes: m.yes, no: m.no });
            }
          }
        } catch { /* transient predict feed hiccup */ }
      }
      for (const { owner, bucket, intent } of active) {
        const cond = intent.eventCondition!;
        const p = probs.get(cond.provider + ":" + cond.marketId);
        if (!p) continue;
        const cur = cond.outcome === "no" ? p.no : p.yes;
        const hit = cond.operator === "gte" ? cur >= cond.thresholdProb : cur <= cond.thresholdProb;
        if (!hit) continue;
        const mark = hub.markets.get(intent.symbol)?.mark;
        if (!mark || !(mark > 0)) continue;
        const lockKey = `evt:${owner}:${intent.id}`;
        if (inFlight.has(lockKey) || (cooldownUntil.get(lockKey) ?? 0) > Date.now()) continue;
        inFlight.add(lockKey);
        void handleServerIntentTrigger(owner, bucket, intent, mark)
          .then((ok) => { if (!ok) cooldownUntil.set(lockKey, Date.now() + 10_000); })
          .finally(() => { inFlight.delete(lockKey); });
      }
    })();
  }, 3000);
}
