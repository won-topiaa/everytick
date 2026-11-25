import { PublicKey } from "@solana/web3.js";
import { sender } from "@/features/perps/server/sender";
import { publicRec, type Until } from "@/features/perps/model/sendstate";
import { readTx } from "@/features/botapi/model/txcheck";
import { body, caller, fail, ok } from "@/features/botapi/server/gate";
export const dynamic = "force-dynamic";
/**
 * POST {tx: base64 signed transaction, wait?: ms up to 3000, until?: "landed"|"confirmed"} → the send record.
 * Only a transaction the key's wallet pays for is taken. We rebroadcast it until it is confirmed or 20 s pass.
 */
export async function POST(req: Request) {
  const c = caller(req, "send");
  if (c instanceof Response) return c;
  const b = await body<{ tx?: unknown; wait?: unknown; until?: unknown }>(req);
  if (!b || typeof b.tx !== "string" || b.tx.length > 4000) return fail("bad_request", "Send {tx} with the signed transaction in base64.", 400);
  const raw = new Uint8Array(Buffer.from(b.tx, "base64"));
  const t = readTx(raw);
  if (!t.ok) return fail("bad_request", t.message, 400);
  if (new PublicKey(t.feePayer).toBase58() !== c.wallet) return fail("not_your_wallet", "This transaction is paid for by another wallet. A key sends only its own wallet's transactions.", 403);
  if (!t.signed) return fail("bad_request", "The transaction is not signed yet. Sign it with the wallet's keypair first.", 400);
  try {
    const hub = sender();
    const r = hub.submit(b.tx);
    const wait = Math.min(3000, Math.max(0, Number(b.wait) || 0));
    const until: Until = b.until === "landed" ? "landed" : "confirmed";
    return ok(publicRec(wait ? (await hub.wait(r.sig, wait, until)) || r : r));
  } catch (e) { return fail("bad_request", String((e as Error)?.message || "The transaction could not be read.").slice(0, 160), 400); }
}
