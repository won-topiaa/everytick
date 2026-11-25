import { PublicKey } from "@solana/web3.js";
import { readObligations } from "@/features/earn/server/lend/kamino";
import { lendingBalance } from "@/features/portfolio/account-value";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { cachedJson } from "@/lib/server/memo";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  if (!allow("wallet-lending:" + clientIp(req), 1, 3, 12)) return Response.json({ error: "Balance update busy." }, { status: 429, headers: { "retry-after": "2" } });
  let owner: string;
  try { owner = new PublicKey(new URL(req.url).searchParams.get("owner") || "").toBase58(); }
  catch { return Response.json({ error: "Invalid Solana address." }, { status: 400 }); }
  try {
    return await cachedJson("wallet-lending:" + owner, 1000, async () => ({ owner, ...lendingBalance(await readObligations(owner)) }));
  } catch {
    return Response.json({ error: "Kamino balance unavailable." }, { status: 503, headers: { "cache-control": "no-store", "retry-after": "3" } });
  }
}
