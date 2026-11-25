import { caller, ok } from "@/features/botapi/server/gate";
import { BUDGET } from "@/features/botapi/server/gate";
export const dynamic = "force-dynamic";
/** GET → the key's wallet, when it ends, and the budgets. A cheap way for a bot to check its key. */
export async function GET(req: Request) {
  const c = caller(req, "read");
  if (c instanceof Response) return c;
  const per = (b: readonly [number, number, number]) => ({ perSecond: b[1], burst: b[2] });
  return ok({ wallet: c.wallet, expiresAt: new Date(c.expiresSec * 1000).toISOString(), limits: { quote: per(BUDGET.quote), build: per(BUDGET.build), send: per(BUDGET.send), read: per(BUDGET.read) } });
}
