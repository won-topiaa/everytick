import { live } from "@/features/perps/server/live";
import { cachedJson } from "@/lib/server/memo";
export const dynamic = "force-dynamic";

/**
 * The front page's row of markets: a few of each kind there is to trade (coins, stocks, a private company, metals,
 * oil, currencies), with the price and the day's change, in under 2 KB. The terminal reads the full list instead.
 */
const ROW = ["SOL", "BTC", "ETH", "HYPE", "NVDA", "TSLA", "GOLD", "SPY", "ANT", "SPCX", "SILVER", "EURUSD", "WTIOIL", "QQQ", "META", "COIN", "MSTR", "USDJPY", "AMD", "XRP"];
const NAME: Record<string, string> = { ANT: "Anthropic", SPCX: "SpaceX", WTIOIL: "Oil", GOLD: "Gold", SILVER: "Silver" };

export async function GET() {
  try {
    const hub = live();
    await hub.ensureStats().catch(() => undefined);
    hub.seal();
    return await cachedJson("front-marks", 2000, () => {
      const by = new Map(hub.list().map((m) => [m.symbol, m]));
      const marks = ROW.flatMap((s) => {
        const m = by.get(s), p = m?.mark ?? m?.mid ?? null;
        return m && p != null && p > 0 ? [{ s, n: NAME[s] || s, p, c: m.change ?? null, dp: m.dp }] : [];
      });
      return { marks, at: Date.now() };
    });
  } catch {
    return Response.json({ marks: [], at: 0 }, { status: 503 });
  }
}
