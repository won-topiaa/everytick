import { quote, FEE_BPS } from "@/features/spot/server/swap";
import { sealQuote } from "@/features/spot/model/seal";
import { isWallet } from "@/features/botapi/model/key";
import { caller, fail, ok, upstream } from "@/features/botapi/server/gate";
import { sealSecret } from "@/lib/server/apisecret";
export const dynamic = "force-dynamic";
/**
 * GET ?in=<mint>&out=<mint>&amount=<raw units of `in`>&slippageBps=<10..5000|auto>
 * → {quote, inAmount, outAmount, minOut, feeLamports, feeBps, expiresAt}. Pass `quote` to /swap/build as it is.
 */
export async function GET(req: Request) {
  const c = caller(req, "quote");
  if (c instanceof Response) return c;
  const p = new URL(req.url).searchParams;
  const inMint = p.get("in") || "", outMint = p.get("out") || "", amount = p.get("amount") || "";
  const raw = p.get("slippageBps") || "auto";
  if (!isWallet(inMint) || !isWallet(outMint) || inMint === outMint) return fail("bad_request", "in and out must be two different token mints.", 400);
  if (!/^[1-9]\d{0,19}$/.test(amount)) return fail("bad_request", "amount is a whole number of the input token's smallest units (lamports for SOL).", 400);
  const slippage: number | "auto" = raw === "auto" ? "auto" : Number(raw);
  if (slippage !== "auto" && !(Number.isInteger(slippage) && slippage >= 10 && slippage <= 5000)) return fail("bad_request", "slippageBps is auto or a whole number from 10 to 5000.", 400);
  try {
    const now = Date.now();
    const q = sealQuote(await quote(inMint, outMint, amount, slippage), sealSecret(), now);
    return ok({ quote: q, inAmount: amount, outAmount: q.outAmount, minOut: q.otherAmountThreshold, slippageBps: q.slippageBps, feeLamports: q.fee?.lamports ?? 0, feeBps: q.fee ? FEE_BPS : 0, expiresAt: new Date(now + 120_000).toISOString() });
  } catch (e) { return upstream(e); }
}
