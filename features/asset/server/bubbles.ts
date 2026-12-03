/**
 * Real-time on-chain Bubble Map (features/asset/model/bubbles.ts):
 *   Stage 1 (instant, <400ms): reads top 60 real holders, pool/exchange/lock classifications, and
 *     already-indexed funders via `tokenHolders(mint, 60)` and returns an immediately interactive
 *     BubbleMap (`enriching: true`) on the very first request — zero 60-second blank wait.
 *   Stage 2 (fast background, ~1–4s): traces missing wallet funders & recent holder-to-holder
 *     token/SOL transfers using batched JSON-RPC `getTransaction` (50/batch × 4 workers against our
 *     local 2ms agave-rpc, falling back to `txDeep` only for older archive txs), then upgrades
 *     the cached map atomically (`enriching: false`).
 */
import "server-only";
import { ANY_TX_VERSION, rpc, rpcRaw, signaturesDeep, txDeep } from "@/lib/server/rpc";
import { tokenHolders } from "@/features/asset/server/holders";
import { cluster, summarize, type BLink, type BubbleMap } from "@/features/asset/model/bubbles";

const READ = 60;
const RECENT = 6;
const KEEP_MS = 30 * 60_000;
const SIG_CONCURRENCY = 16;
const TX_BATCH = 50;
const TX_WORKERS = 4;
const ARCHIVE_CAP = 36;
const MAX_WALLETS_TRACE = 40;
const MAX_CONCURRENT_ENRICH = 4;
const MAX_ENRICH_QUEUE = 20;
let enrichRunning = 0;
const enrichQueue: (() => void)[] = [];

async function withEnrichSlot<T>(fn: () => Promise<T>): Promise<T | null> {
  if (enrichRunning >= MAX_CONCURRENT_ENRICH) {
    if (enrichQueue.length >= MAX_ENRICH_QUEUE) return null;
    await new Promise<void>((resolve) => enrichQueue.push(resolve));
  }
  enrichRunning += 1;
  try {
    return await fn();
  } finally {
    enrichRunning -= 1;
    const next = enrichQueue.shift();
    if (next) next();
  }
}

type Tx = {
  transaction?: { message?: { accountKeys?: (string | { pubkey: string })[] } };
  meta?: {
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: Tb[];
    postTokenBalances?: Tb[];
    loadedAddresses?: { writable?: string[]; readonly?: string[] };
  };
};
type Tb = { accountIndex: number; mint: string; owner?: string; uiTokenAmount?: { amount?: string } };
type TopHolder = { address: string; share: number | null; kind: string; label?: string | null; funder?: string | null };

interface CacheEntry {
  at: number;
  map: BubbleMap | null;
  initP: Promise<BubbleMap | null> | null;
  enrichP: Promise<void> | null;
}

const g = globalThis as unknown as { __etBubbles?: Map<string, CacheEntry> };
const cache = (g.__etBubbles ??= new Map());

const keysOf = (t: Tx) => [
  ...(t.transaction?.message?.accountKeys || []).map((k) => (typeof k === "string" ? k : k.pubkey)),
  ...(t.meta?.loadedAddresses?.writable || []),
  ...(t.meta?.loadedAddresses?.readonly || []),
];

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]).catch(() => null as R);
      }
    }),
  );
  return out;
}

/** Batch getTransaction against our 2ms local agave-rpc first, falling back to archive txDeep only for missed sigs. */
async function readTxsFast(sigs: string[], archiveLimit = ARCHIVE_CAP): Promise<Map<string, Tx>> {
  const found = new Map<string, Tx>();
  if (!sigs.length) return found;
  const chunks: string[][] = [];
  for (let i = 0; i < sigs.length; i += TX_BATCH) chunks.push(sigs.slice(i, i + TX_BATCH));
  const missed: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      const body = JSON.stringify(
        chunk.map((sig, idx) => ({
          jsonrpc: "2.0",
          id: idx,
          method: "getTransaction",
          params: [sig, { encoding: "json", maxSupportedTransactionVersion: ANY_TX_VERSION, commitment: "confirmed" }],
        })),
      );
      let arr: unknown = null;
      try {
        arr = JSON.parse((await rpcRaw(body)).text);
      } catch {
        missed.push(...chunk);
        continue;
      }
      if (!Array.isArray(arr)) {
        missed.push(...chunk);
        continue;
      }
      const byId = new Map<unknown, { result?: Tx | null }>();
      for (const row of arr) byId.set((row as { id?: unknown } | null)?.id, row as { result?: Tx | null });
      for (let idx = 0; idx < chunk.length; idx++) {
        const res = byId.get(idx)?.result;
        if (res && res.meta) found.set(chunk[idx], res);
        else missed.push(chunk[idx]);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(TX_WORKERS, chunks.length) }, () => worker()));

  if (missed.length && archiveLimit > 0) {
    const pick = missed.slice(0, archiveLimit);
    await pool(pick, 10, async (sig) => {
      const t = await txDeep<Tx>(sig, { maxSupportedTransactionVersion: 0, encoding: "json" }, null).catch(() => null);
      if (t && t.meta) found.set(sig, t);
      return null;
    });
  }
  return found;
}

/** Fast signature lookup: tries local 2ms RPC first, falls back to history lane when needed. */
async function sigsFast(addr: string, limit: number): Promise<{ sigs: { signature: string; err: unknown; blockTime?: number | null }[]; whole: boolean }> {
  try {
    const local = await rpc<{ signature: string; err: unknown; blockTime?: number | null }[]>(
      "getSignaturesForAddress",
      [addr, { limit, commitment: "confirmed" }],
      2500,
    );
    if (Array.isArray(local) && local.length) {
      return { sigs: local, whole: local.length < limit };
    }
  } catch { /* fall through to deep */ }
  const deep = await signaturesDeep(addr, limit, null).catch(() => null);
  return { sigs: deep?.sigs || [], whole: Boolean(deep?.whole) };
}

function payerFromTx(t: Tx, addr: string): string | null {
  const keys = keysOf(t);
  const pre = t.meta?.preBalances || [];
  const post = t.meta?.postBalances || [];
  let best: string | null = null;
  let drop = 0;
  keys.forEach((k, i) => {
    const d = (pre[i] ?? 0) - (post[i] ?? 0);
    if (k !== addr && d > drop) {
      drop = d;
      best = k;
    }
  });
  return best;
}

/** Token or SOL moving directly between two of the largest holders in one transaction. */
function linksIn(t: Tx, mint: string, holders: Set<string>): BLink[] {
  const out: BLink[] = [];
  const tok = new Map<string, bigint>();
  for (const [list, sign] of [
    [t.meta?.preTokenBalances, -1n],
    [t.meta?.postTokenBalances, 1n],
  ] as const) {
    for (const b of list || []) {
      if (b.mint !== mint || !b.owner || !holders.has(b.owner)) continue;
      tok.set(b.owner, (tok.get(b.owner) || 0n) + sign * BigInt(b.uiTokenAmount?.amount || "0"));
    }
  }
  const ups = [...tok].filter(([, d]) => d > 0n).map(([o]) => o);
  const downs = [...tok].filter(([, d]) => d < 0n).map(([o]) => o);
  for (const a of downs) for (const b of ups) if (a !== b) out.push({ a, b, kind: "token" });

  const keys = keysOf(t);
  const pre = t.meta?.preBalances || [];
  const post = t.meta?.postBalances || [];
  const solUp: string[] = [];
  const solDown: string[] = [];
  keys.forEach((k, i) => {
    if (!holders.has(k)) return;
    const d = (post[i] ?? 0) - (pre[i] ?? 0);
    if (d > 1_000_000) solUp.push(k);
    else if (d < -1_000_000) solDown.push(k);
  });
  for (const a of solDown) for (const b of solUp) if (a !== b) out.push({ a, b, kind: "sol" });
  return out;
}

function assembleMap(
  mint: string,
  top: TopHolder[],
  funder: Map<string, string | null>,
  extraLinks: BLink[],
  enriching: boolean,
): BubbleMap {
  const holders = new Set(top.map((h) => h.address));
  const seen = new Set<string>();
  const links: BLink[] = [];
  const pushLink = (l: BLink) => {
    if (l.a === l.b) return;
    const k = [l.a, l.b].sort().join("|") + ":" + l.kind;
    if (seen.has(k)) return;
    seen.add(k);
    links.push(l);
  };
  for (const l of extraLinks) pushLink(l);
  for (const [a, f] of funder) {
    if (f && holders.has(f)) pushLink({ a: f, b: a, kind: "funder" });
  }
  const { nodes, links: drawn, clusters } = cluster(
    top.map((h) => ({
      address: h.address,
      share: h.share as number,
      kind: h.kind,
      label: h.label ?? null,
      funder: h.kind === "wallet" || h.kind === "named" ? funder.get(h.address) ?? null : null,
    })),
    links,
  );
  return {
    mint,
    nodes,
    links: drawn,
    clusters,
    at: Date.now(),
    read: top.length,
    summary: summarize(clusters, top.length),
    enriching,
  };
}

/** Stage 2: fast batched on-chain funder & transfer enrichment (~1–4s). */
async function enrichOnChain(mint: string, top: TopHolder[]): Promise<BubbleMap> {
  const holders = new Set(top.map((h) => h.address));
  const wallets = top.filter((h) => h.kind === "wallet" || h.kind === "named").slice(0, MAX_WALLETS_TRACE);
  const funder = new Map(top.map((h) => [h.address, h.funder || null] as [string, string | null]));

  // 1. Parallel signature reads (16 concurrent; only walk 1000 sigs if funder is unknown)
  const sigReads = await pool(wallets, SIG_CONCURRENCY, async (h) => {
    const knownFunder = Boolean(funder.get(h.address));
    const list = await sigsFast(h.address, knownFunder ? RECENT : 1000);
    const ok = list.sigs.filter((s) => !s.err);
    const recent = ok.slice(0, RECENT).map((s) => s.signature);
    const firstSig = !knownFunder && list.whole && list.sigs.length < 1000 && ok.length ? ok[ok.length - 1].signature : null;
    return { address: h.address, recent, firstSig };
  });

  // 2. Collect ALL first-tx sigs + recent transfer sigs and fetch them in ONE fast batched pass!
  const firstByAddr = new Map<string, string>();
  const allSigs = new Set<string>();
  for (const r of sigReads) {
    if (!r) continue;
    if (r.firstSig) {
      firstByAddr.set(r.address, r.firstSig);
      allSigs.add(r.firstSig);
    }
    for (const s of r.recent) allSigs.add(s);
  }

  const txMap = await readTxsFast([...allSigs]);

  // 3. Extract funders from first transactions
  for (const [addr, sig] of firstByAddr) {
    if (funder.get(addr)) continue;
    const t = txMap.get(sig);
    if (!t) continue;
    const payer = payerFromTx(t, addr);
    if (payer) funder.set(addr, payer);
  }

  // 4. Extract direct token & SOL transfer links between holders
  const transferLinks: BLink[] = [];
  for (const t of txMap.values()) {
    for (const l of linksIn(t, mint, holders)) transferLinks.push(l);
  }

  return assembleMap(mint, top, funder, transferLinks, false);
}

/**
 * Returns a real on-chain BubbleMap immediately (<400ms Stage 1 with top 60 holders & pre-indexed funders),
 * while enriching full transfer & deep-funder links in the background (~1–4s).
 */
export async function bubbleMap(mint: string): Promise<BubbleMap | null> {
  let entry = cache.get(mint);
  if (entry?.map && !entry.map.enriching && Date.now() - entry.at < KEEP_MS) {
    return entry.map;
  }
  if (!entry) {
    entry = { at: 0, map: null, initP: null, enrichP: null };
    cache.set(mint, entry);
    if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  }
  if (entry.map) {
    return entry.map;
  }
  if (!entry.initP) {
    const cur = entry;
    cur.initP = (async () => {
      const book = await tokenHolders(mint, READ);
      const top = (book.top || []).filter((h) => h.share != null).slice(0, READ) as TopHolder[];
      if (!top.length) return null;
      const baseFunder = new Map(top.map((h) => [h.address, h.funder || null] as [string, string | null]));
      const initial = assembleMap(mint, top, baseFunder, [], true);
      cur.map = initial;
      cur.at = Date.now();
      if (!cur.enrichP) {
        cur.enrichP = withEnrichSlot(() => enrichOnChain(mint, top))
          .then((full) => {
            if (full) {
              cur.map = full;
              cur.at = Date.now();
            } else if (cur.map) {
              cur.map = { ...cur.map, enriching: false };
            }
          })
          .catch(() => {
            if (cur.map) cur.map = { ...cur.map, enriching: false };
          })
          .finally(() => {
            cur.enrichP = null;
          });
      }
      return initial;
    })()
      .catch(() => null)
      .finally(() => {
        cur.initP = null;
      });
  }
  return entry.initP;
}
