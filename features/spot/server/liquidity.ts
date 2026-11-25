/**
 * Live liquidity events for the terminal: read from the holder index next to our node (127.0.0.1:8920/liquidity),
 * each pool given its venue, its token a name and price, its move a dollar size (features/spot/model/liquidity.ts).
 * Where the index does not run (the standby) the answer says so.
 */
import "server-only";
import { rpc } from "@/lib/server/rpc";
import { tokenLookup } from "@/features/spot/server/tokens";
import { solUsd } from "@/features/spot/server/tokentape";
import { DEX_AUTHORITIES, DEX_PROGRAMS, readLiq, type Liq, type RawLiq, type TokenFacts } from "@/features/spot/model/liquidity";

const HOLDERS_URL = process.env.HOLDERS_URL || "http://127.0.0.1:8920";
const g = globalThis as unknown as { __etLiq?: { at: number; out: { ready: boolean; events: Liq[] } | null; pending: Promise<unknown> | null; dex: Map<string, string | null>; tok: Map<string, { at: number; f: TokenFacts | null }> } };
const st = (g.__etLiq ??= { at: 0, out: null, pending: null, dex: new Map(), tok: new Map() });

/** the venue of each pool address: a shared authority we know, or the program that owns the pool account */
async function venues(pools: string[]) {
  const ask = [...new Set(pools)].filter((p) => !(p in DEX_AUTHORITIES) && !st.dex.has(p));
  for (let i = 0; i < ask.length; i += 100) {
    const part = ask.slice(i, i + 100);
    const r = await rpc<{ value: ({ owner: string } | null)[] }>("getMultipleAccounts", [part, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }], 8000).catch(() => null);
    part.forEach((p, k) => { const owner = r?.value?.[k]?.owner; st.dex.set(p, owner ? DEX_PROGRAMS[owner] ?? null : null); });
  }
  if (st.dex.size > 50_000) st.dex.clear();
}

async function facts(mints: string[]) {
  const now = Date.now();
  const ask = [...new Set(mints)].filter((m) => { const c = st.tok.get(m); return !c || now - c.at > 300_000; }).slice(0, 40);
  await Promise.all(ask.map(async (m) => {
    const t = (await tokenLookup(m).catch(() => null))?.token;
    st.tok.set(m, { at: now, f: t ? { symbol: t.symbol, name: t.name, icon: t.icon ?? null, decimals: t.decimals, price: t.price ?? null } : null });
  }));
  if (st.tok.size > 20_000) st.tok.clear();
}

async function refresh() {
  const j = await fetch(HOLDERS_URL + "/liquidity?limit=400", { signal: AbortSignal.timeout(3000), cache: "no-store" }).then((r) => r.json() as Promise<{ ready: boolean; events: RawLiq[] }>).catch(() => null);
  if (!j) { st.out = { ready: false, events: [] }; return; }
  await venues(j.events.map((e) => e.pool));
  await facts(j.events.flatMap((e) => e.legs.map((l) => l.mint)).filter((m) => !m.startsWith("So1111") && !m.startsWith("EPjFWdd") && !m.startsWith("Es9vMF")));
  const sol = solUsd() || null;
  const events = j.events.map((e) => readLiq(e, DEX_AUTHORITIES[e.pool] ?? st.dex.get(e.pool) ?? null, (m) => st.tok.get(m)?.f ?? null, sol))
    .filter((x): x is Liq => !!x && (x.kind === "new" || (x.usd ?? 0) >= 500)).reverse().slice(0, 200);
  st.out = { ready: j.ready, events };
}

/** The newest liquidity events, newest first; refreshed at most every second. */
export async function liquidity(): Promise<{ ready: boolean; events: Liq[]; available: boolean }> {
  if (Date.now() - st.at > 1000 && !st.pending) {
    st.at = Date.now();
    st.pending = refresh().finally(() => { st.pending = null; });
  }
  if (!st.out && st.pending) await st.pending;
  const out = st.out || { ready: false, events: [] };
  return { ...out, available: out.ready || out.events.length > 0 };
}
