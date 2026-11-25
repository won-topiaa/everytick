/**
 * A token's largest holders, from Jupiter's data host (datapi.jup.ag/v1/holders/<mint>: the hundred largest, with
 * its labels for pools, exchanges, locks and known wallets; no key), shaped by features/asset/model/holders.ts with what we know
 * of the token ourselves: its supply, its deployer, and the launch roles our own analysis found.
 *
 * The list is kept per mint for two minutes; a second request while the first is in flight shares it. The
 * shaping is done again for every answer, so a supply or a launch report that arrives after the list still shows
 * up without asking the source again. When the source fails, the last list is served and marked stale; when it
 * refuses (429) it is left alone for half a minute — the same host draws our token charts.
 *
 * It is not a documented API. Nothing else depends on it, and an answer in a shape we do not know is an error,
 * not an empty list.
 */
import "server-only";
import { lockAddresses, shapeHolders, type HolderBook, type HolderContext } from "@/features/asset/model/holders";
import { JUP_LOCK_PROGRAM, lockView, readJupLock, type LockEscrow } from "@/features/asset/model/locks";
import { rpc } from "../../../lib/server/rpc";
import { tokenLookup } from "../../spot/server/tokens";
import { intelPeek } from "../../scout/server/intel";

const SOURCE = "https://datapi.jup.ag/v1/holders/";
const FRESH_MS = 120_000, KEEP = 300, MAX_IN_FLIGHT = 4, PAUSE_MS = 30_000, CONTEXT_WAIT_MS = 1500;
export interface HolderAnswer extends HolderBook { stale: boolean }

interface Kept { raw: { holders: unknown[]; count: unknown }; at: number; /** the escrows behind the holders marked as locks, read with the list */ locks: Map<string, LockEscrow> }
const kept = new Map<string, Kept>();
const flying = new Map<string, Promise<Kept>>();
let pausedUntil = 0;

/* eslint-disable @typescript-eslint/no-explicit-any */
async function read(mint: string): Promise<Kept> {
  const r = await fetch(SOURCE + mint, { cache: "no-store", signal: AbortSignal.timeout(6000), headers: { accept: "application/json" } });
  if (r.status === 429) { pausedUntil = Date.now() + PAUSE_MS; throw new Error("holder source asked us to slow down"); }
  if (!r.ok) throw new Error("holder source answered " + r.status);
  const j: any = await r.json();
  if (!j || !Array.isArray(j.holders)) throw new Error("holder source answered in a shape we do not know");
  // only what the shaping reads is kept: the full answer is three times the size
  const holders = (j.holders as any[]).slice(0, 100).map((h) => ({
    address: h?.address, amount: h?.amount, tags: h?.tags, holderTags: h?.holderTags, walletCategories: h?.walletCategories,
    addressInfo: h?.addressInfo ? { fundingAddress: h.addressInfo.fundingAddress } : null,
  }));
  const raw = { holders, count: j.count };
  return { raw, at: Date.now(), locks: await readLocks(mint, lockAddresses(raw)) };
}

/**
 * The lock accounts behind the holders the source marks as locks: one request, and only escrows of Jupiter's lock
 * program holding this very token count. A node that does not answer leaves the rows as the source labelled them.
 */
async function readLocks(mint: string, addresses: string[]): Promise<Map<string, LockEscrow>> {
  const out = new Map<string, LockEscrow>();
  if (!addresses.length) return out;
  const r = await rpc<{ value: ({ owner: string; data: [string, string] } | null)[] }>("getMultipleAccounts", [addresses, { encoding: "base64", commitment: "confirmed" }], 5000).catch(() => null);
  r?.value.forEach((v, i) => {
    const e = v && v.owner === JUP_LOCK_PROGRAM ? readJupLock(Buffer.from(v.data[0], "base64")) : null;
    if (e && e.mint === mint) out.set(addresses[i], e);
  });
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const ROLE: Record<string, string> = { dev: "deployer", moved: "from the deployer", bundle: "launch block", sniper: "sniper", early: "early buyer" };

/** Supply, price, deployer and launch roles: whatever is already known, without making the answer wait for more. */
async function context(mint: string): Promise<HolderContext> {
  const looked = await Promise.race([
    tokenLookup(mint).then((r) => r.token, () => null),
    new Promise<null>((ok) => setTimeout(() => ok(null), CONTEXT_WAIT_MS)),
  ]);
  const price = looked?.price && looked.price > 0 ? looked.price : null;
  // the fully diluted value is supply × price from one snapshot, so this is the supply in the units holders are listed in
  const supply = price && looked?.fdv && looked.fdv > 0 ? looked.fdv / price : null;
  const intel = intelPeek(mint)?.intel;
  const roles = new Map<string, string>();
  if (intel?.coverage === "launch") for (const w of intel.wallets) if (ROLE[w.role]) roles.set(w.address, ROLE[w.role]);
  return { supply, price, dev: looked?.dev || intel?.dev.address || null, roles };
}

export async function tokenHolders(mint: string, rows?: number): Promise<HolderAnswer> {
  const have = kept.get(mint);
  let list: Kept | null = have && Date.now() - have.at < FRESH_MS ? have : null;
  let stale = false;
  if (!list) {
    let job = flying.get(mint);
    if (!job && (flying.size >= MAX_IN_FLIGHT || Date.now() < pausedUntil)) {
      if (!have) throw new Error("busy");
      list = have; stale = true;
    } else {
      if (!job) {
        job = read(mint).then((got) => {
          kept.delete(mint); kept.set(mint, got); // re-inserted so the map stays in order of last refresh
          if (kept.size > KEEP) for (const k of kept.keys()) { kept.delete(k); if (kept.size <= KEEP - 50) break; }
          return got;
        }).finally(() => flying.delete(mint));
        flying.set(mint, job);
      }
      try { list = await job; }
      catch (e) {
        if (!have) throw e;
        list = have; stale = true;
      }
    }
  }
  const ctx = await context(mint);
  // where each lock stands is worked out now, so "next unlock" is right however old the list is
  const now = Date.now();
  ctx.locks = new Map([...list.locks].map(([address, e]) => [address, lockView(e, now)]));
  return { ...shapeHolders(mint, list.raw, ctx, list.at, rows), stale };
}
