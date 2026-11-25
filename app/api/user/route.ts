import { pk } from "@/features/perps/server/indexer";
import { getProgramAccounts } from "@/lib/server/rpc";
import { json } from "@/features/perps/server/util";
import { PROGRAM_ID, USER_SIZE } from "@/features/perps/model/chain";
import { cap } from "@/lib/bounded";
export const dynamic = "force-dynamic";
const cache = new Map<string, { at: number; v: string[] }>();
/** User accounts (2048 B) whose authority is `owner`: any account, not only the ones this UI created with a seed. */
export async function GET(req: Request) {
  const owner = pk(new URL(req.url).searchParams.get("owner") || ""); if (!owner) return json({ error: "owner required" }, 400);
  const c = cache.get(owner); if (c && Date.now() - c.at < 5000) return json({ owner, users: c.v });
  try {
    const r = await getProgramAccounts(PROGRAM_ID.toBase58(), [{ dataSize: USER_SIZE }, { memcmp: { offset: 8, bytes: owner } }], { offset: 0, length: 8 });
    const v = r.filter((x) => x.data.readBigUInt64LE(0) === 0x5045525055535201n).map((x) => x.pubkey);
    cap(cache.set(owner, { at: Date.now(), v }), 5000); return json({ owner, users: v });
  } catch { return json({ error: "lookup failed" }, 502); }
}
