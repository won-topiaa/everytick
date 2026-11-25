import { openTape, tapeStatus, validMint } from "@/features/spot/server/tokentape";
import { knownPools } from "@/features/spot/server/tokens";
import { pickLarge } from "@/features/asset/model/largetrades";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

/**
 * The large trades our tape holds for a token and the wallets behind them (features/asset/model/largetrades.ts).
 * `loading` is true while the tape is still reading the token's recent history from the node; `live` says whether
 * the trade feed is connected at all.
 */
export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("tlarge:" + clientIp(req), 1, 2, 20)) return Response.json({ error: "rate limited" }, { status: 429 });
  const { mint } = await ctx.params;
  if (!validMint(mint)) return Response.json({ error: "bad mint" }, { status: 400 });
  try {
    const tape = openTape(mint, knownPools(mint));
    const loading = !tape.loaded;
    return Response.json({ mint, ...pickLarge(tape.prints), loading, live: tapeStatus().connected, at: Date.now() }, { headers: { "cache-control": loading ? "no-store" : "public, max-age=3" } });
  } catch { return Response.json({ error: "unavailable" }, { status: 503, headers: { "cache-control": "no-store" } }); }
}
