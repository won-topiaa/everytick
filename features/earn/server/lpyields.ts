/**
 * The LP list's source: DefiLlama's yields index (one public file of every pool it tracks, ~10 MB), read every
 * half hour on the worker and kept as the few hundred Solana pools the list shows. A read that fails keeps the
 * last list.
 */
import "server-only";
import { shapePools, type LpPool } from "@/features/earn/model/lpyields";

const EVERY_MS = 30 * 60_000;
const G = globalThis as { __etLp?: { at: number; pools: LpPool[]; busy: Promise<void> | null; tried: number } };
const S = G.__etLp ??= { at: 0, pools: [], busy: null, tried: 0 };

async function read() {
  S.tried = Date.now();
  const r = await fetch("https://yields.llama.fi/pools", { signal: AbortSignal.timeout(30_000), headers: { accept: "application/json" } });
  if (!r.ok) throw new Error("yields " + r.status);
  const pools = shapePools((await r.json() as { data?: unknown }).data);
  if (pools.length) { S.pools = pools; S.at = Date.now(); }
}

export async function lpYields(): Promise<{ at: number; pools: LpPool[] }> {
  const due = Date.now() - S.at > EVERY_MS && Date.now() - S.tried > 60_000;
  if (due && !S.busy) S.busy = read().catch(() => undefined).finally(() => { S.busy = null; });
  if (!S.pools.length && S.busy) await S.busy;
  return { at: S.at, pools: S.pools };
}
