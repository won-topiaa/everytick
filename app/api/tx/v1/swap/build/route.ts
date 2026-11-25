import { buildSwap, type Quote } from "@/features/spot/server/swap";
import { checkSeal } from "@/features/spot/model/seal";
import { body, caller, fail, ok, upstream } from "@/features/botapi/server/gate";
import { sealSecret } from "@/lib/server/apisecret";
export const dynamic = "force-dynamic";
/**
 * POST {quote, priority?: "normal"|"fast"|"turbo"} → {tx, lastValidBlockHeight, feeLamports}.
 * `tx` is a base64 versioned transaction for the key's wallet, unsigned. Sign it and POST it to /send.
 */
export async function POST(req: Request) {
  const c = caller(req, "build");
  if (c instanceof Response) return c;
  const b = await body<{ quote?: unknown; priority?: unknown }>(req);
  if (!b) return fail("bad_request", "Send {quote, priority?} as JSON.", 400);
  const sealed = checkSeal(b.quote, sealSecret(), Date.now(), 120_000);
  if (!sealed.ok) return fail(sealed.code, sealed.message, 400);
  const priority = b.priority === "normal" || b.priority === "turbo" ? b.priority : "fast";
  const { seal: _s, sealedAt: _t, ...q } = b.quote as Quote & { seal?: string; sealedAt?: number }; void _s; void _t;
  try {
    const built = await buildSwap(q, c.wallet, priority);
    return ok({ tx: built.swapTransaction, wallet: c.wallet, lastValidBlockHeight: built.lastValidBlockHeight, feeLamports: built.feeLamports });
  } catch (e) { return upstream(e); }
}
