/**
 * Meteora's DLMM pools for a token (features/asset/model/lp.ts shapes them): kept two minutes per mint, shared while a request is
 * in flight, the last answer served marked stale when the service fails, at most four requests at once.
 */
import "server-only";
import { shapeLp, type LpBook } from "@/features/asset/model/lp";

const SOURCE = "https://dlmm.datapi.meteora.ag/pools?page_size=40&sort_by=tvl:desc&query=";
const FRESH_MS = 120_000, KEEP = 300, MAX_IN_FLIGHT = 4;
export interface LpAnswer extends LpBook { stale: boolean }

const kept = new Map<string, LpBook>();
const flying = new Map<string, Promise<LpBook>>();

async function read(mint: string): Promise<LpBook> {
  const r = await fetch(SOURCE + mint, { cache: "no-store", signal: AbortSignal.timeout(6000), headers: { accept: "application/json" } });
  if (!r.ok) throw new Error("pool service answered " + r.status);
  const j: unknown = await r.json();
  if (!j || typeof j !== "object" || !Array.isArray((j as { data?: unknown }).data)) throw new Error("pool service answered in a shape we do not know");
  return shapeLp(mint, j);
}

export async function tokenLp(mint: string): Promise<LpAnswer> {
  const have = kept.get(mint);
  if (have && Date.now() - have.at < FRESH_MS) return { ...have, stale: false };
  let job = flying.get(mint);
  if (!job) {
    if (flying.size >= MAX_IN_FLIGHT) {
      if (have) return { ...have, stale: true };
      throw new Error("busy");
    }
    job = read(mint).then((book) => {
      kept.delete(mint); kept.set(mint, book);
      if (kept.size > KEEP) for (const k of kept.keys()) { kept.delete(k); if (kept.size <= KEEP - 50) break; }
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
