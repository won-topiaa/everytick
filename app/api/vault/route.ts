import { indexer, pk } from "@/features/perps/server/indexer";
import { getProgramAccounts } from "@/lib/server/rpc";
import { json } from "@/features/perps/server/util";
import { PROGRAM_ID, VDEP_SIZE, decodeVaultDeposit } from "@/features/perps/model/chain";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const ix = indexer(); const v: any = ix.vaultView();
  const owner = pk(new URL(req.url).searchParams.get("owner") || "");
  if (owner && v.configured && v.account && !v.missing) {
    const r = await getProgramAccounts(PROGRAM_ID.toBase58(), [{ dataSize: VDEP_SIZE }, { memcmp: { offset: 8, bytes: v.account } }, { memcmp: { offset: 40, bytes: owner } }]).catch(() => []);
    v.mine = r.map((x) => ({ key: x.pubkey, ...decodeVaultDeposit(x.data) }));
  }
  if (v.state) v.state = { ...v.state };
  return json(v);
}
