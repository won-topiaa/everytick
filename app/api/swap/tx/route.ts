import { readObjectBody } from "@/lib/server/request-body";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { USDC } from "@/features/wallet/model/pnl";
import { toInstruction, buildSwap, type Quote } from "@/features/spot/server/swap";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readCookie } from "@/features/points/server/http";
import { checkSeal } from "@/features/spot/model/seal";
import { sealSecret } from "@/lib/server/apisecret";
/** a ticket can sit open a while before its button is pressed: the seal here guards the fee, not freshness */
const MAX_AGE_MS = 15 * 60_000;
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  if (!allow("swaptx:" + clientIp(req), 1, 20, 60)) return Response.json({ error: "rate limited" }, { status: 429 });
  const input = await readObjectBody<{ quote?: Quote; user?: string; userPublicKey?: string; priority?: "normal" | "fast" | "turbo"; deposit?: "phoenix" }>(req, 128 * 1024);
  if (!input.ok) return Response.json({ error: "Invalid swap request." }, { status: input.status });
  const b = input.value;
  const user = b.user || b.userPublicKey || "";
  if (!b.quote?.inputMint || !user || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(user)) return Response.json({ error: "quote and user required" }, { status: 400 });
  const sealed = checkSeal(b.quote, sealSecret(), Date.now(), b.deposit === "phoenix" ? 30_000 : MAX_AGE_MS);
  if (!sealed.ok) return Response.json({ error: sealed.message, code: sealed.code }, { status: 400 });
  const { seal: _seal, sealedAt: _at, ...q } = b.quote as Quote & { seal?: string; sealedAt?: number }; void _seal; void _at;
  try {
    let phoenix;
    if (b.deposit === "phoenix") {
      if (q.outputMint !== USDC || q.inputMint === USDC || !/^[1-9][0-9]{0,19}$/.test(q.otherAmountThreshold))
        return Response.json({ error: "Choose a token to swap to USDC." }, { status: 400 });
      const res = await fetch("http://127.0.0.1:" + (process.env.RELAY_PORT || "8791") + "/tx", {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ kind: "usdc-deposit-parts", authority: user, atoms: q.otherAmountThreshold }),
      });
      const parts = await res.json();
      if (!res.ok || !parts.ok || !parts.table || !parts.instructions?.length) throw Error("Phoenix deposit instructions unavailable.");
      phoenix = { table: parts.table, instructions: parts.instructions.map(toInstruction) };
    }
    return Response.json(await buildSwap(q, user, b.priority || "fast", readCookie(req, "et_ref"), phoenix));
  }
  catch (e) { return Response.json({ error: String((e as Error).message) }, { status: 502 }); }
}
