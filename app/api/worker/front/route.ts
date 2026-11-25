import { rpc } from "@/lib/server/rpc";
import { pulse } from "@/features/spot/server/tokens";
import { tradeMarkets } from "@/features/perps/server/venuetrade";
import { geyserStatus } from "@/features/spot/server/geyser";
export const dynamic = "force-dynamic";

/**
 * The front page's figures, in one small answer (it used to read three lists, 240 KB, to count them):
 * how many perps and tokens there are, and Solana's own clock: the slot now, how long a slot takes and how many
 * transactions (votes left out) a block carries, from the chain's last few minutes of performance samples.
 */
type Front = { perps: number; tokens: number; launched1h: number; slot: number; at: number; slotMs: number; txPerSlot: number };
let memo: { at: number; v: Promise<Front> } | null = null, chain: { at: number; slotMs: number; txPerSlot: number } | null = null, perps = { at: 0, n: 0 };

async function read(): Promise<Front> {
  const now = Date.now();
  if (!chain || now - chain.at > 30_000) {
    const s = await rpc<{ numNonVoteTransactions?: number; numSlots: number; samplePeriodSecs: number }[]>("getRecentPerformanceSamples", [5], 4000).catch(() => null);
    const ok = (s || []).filter((x) => x.numSlots > 0 && x.samplePeriodSecs > 0 && x.numNonVoteTransactions != null);
    if (ok.length) { const slots = ok.reduce((a, x) => a + x.numSlots, 0); chain = { at: now, slotMs: ok.reduce((a, x) => a + x.samplePeriodSecs * 1000, 0) / slots, txPerSlot: ok.reduce((a, x) => a + (x.numNonVoteTransactions || 0), 0) / slots }; }
  }
  if (now - perps.at > 60_000) { const m = await tradeMarkets().catch(() => null); if (m) perps = { at: now, n: m.markets.length }; }
  const g = geyserStatus(), p = pulse() as { counts?: { tracked?: number; launched1h?: number } };
  const slot = g.connected && g.lastSlot > 0 ? g.lastSlot : await rpc<number>("getSlot", [{ commitment: "confirmed" }], 3000).catch(() => 0);
  return { perps: perps.n, tokens: p.counts?.tracked || 0, launched1h: p.counts?.launched1h || 0, slot, at: Date.now(), slotMs: Math.round(chain?.slotMs || 400), txPerSlot: Math.round(chain?.txPerSlot || 0) };
}

export async function GET() {
  if (!memo || Date.now() - memo.at > 3000) { memo = { at: Date.now(), v: read() }; memo.v.catch(() => { memo = null; }); }
  try { return Response.json(await memo.v, { headers: { "cache-control": "public, max-age=2, s-maxage=3, stale-while-revalidate=20" } }); }
  catch { return Response.json({ error: "busy" }, { status: 503, headers: { "cache-control": "no-store" } }); }
}
