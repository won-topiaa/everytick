/**
 * A token's pools, from DEX Screener's public token-pairs endpoint (no key; the one source found that lists every
 * pool — Jupiter's pool endpoint answers with a single pool per token).
 *
 * One answer per mint is kept for a minute. A second request for the same mint while the first is in flight
 * shares it. When the source fails, the last good answer is served and marked stale; only a mint we have never
 * had an answer for gets an error.
 */
import "server-only";
import { launchPoolHint, poolQuoteSymbol, tokenDetail } from "@/features/spot/server/tokens";
import { verifiedCurve } from "@/features/spot/server/launchpool";
import { shapePools, type PoolBook } from "@/features/asset/model/pools";

const SOURCE = "https://api.dexscreener.com/token-pairs/v1/solana/";
const FRESH_MS = 60_000, KEEP = 400, MAX_IN_FLIGHT = 6;
export interface PoolAnswer extends PoolBook { stale: boolean }

const kept = new Map<string, PoolBook>();
const flying = new Map<string, Promise<PoolBook>>();

async function read(mint: string): Promise<PoolBook> {
  const r = await fetch(SOURCE + mint, { cache: "no-store", signal: AbortSignal.timeout(6000), headers: { accept: "application/json", "user-agent": "everytick/1.0 (+https://everytick.xyz)" } });
  if (!r.ok) throw new Error("pool source answered " + r.status);
  const pairs: unknown = await r.json();
  // an unknown token is an empty list; anything that is not a list is the source misbehaving
  if (!Array.isArray(pairs)) throw new Error("pool source answered in a shape we do not know");
  const book = shapePools(mint, pairs);
  let hint = launchPoolHint(mint);
  if (!hint && !book.pools.length) {
    await tokenDetail(mint).catch(() => null);
    hint = launchPoolHint(mint);
  }
  if (hint && !hint.graduated && (hint.ray || hint.dbc) && ![...book.pools, ...(book.rest.pools ?? [])].some(p => p.kind === "LaunchLab" || p.kind === "DBC")) {
    const curve = await verifiedCurve(mint, hint).catch(() => null);
    if (curve) return { ...shapePools(mint, pairs, book.at, { ...curve, against: poolQuoteSymbol(curve.quoteMint) }), launchpad: curve.launchpad };
  }
  return { ...book, launchpad: hint?.launchpad };
}

export async function tokenPools(mint: string): Promise<PoolAnswer> {
  const have = kept.get(mint);
  if (have && Date.now() - have.at < FRESH_MS) return { ...have, stale: false };
  let job = flying.get(mint);
  if (!job) {
    if (flying.size >= MAX_IN_FLIGHT) {
      if (have) return { ...have, stale: true };
      throw new Error("busy");
    }
    job = read(mint).then((book) => {
      kept.delete(mint); kept.set(mint, book); // re-inserted so the map stays in order of last refresh
      if (kept.size > KEEP) for (const k of kept.keys()) { kept.delete(k); if (kept.size <= KEEP - 100) break; }
      return book;
    }).finally(() => flying.delete(mint));
    flying.set(mint, job);
  }
  try { return { ...(await job), stale: false }; }
  catch (e) {
    if (have) return { ...have, stale: true };
    throw e;
  }
}
