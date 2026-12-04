import { alphaCounts, alphaJoin } from "@/features/points/server/alpha";
import { cleanEmail, cleanHandle } from "@/features/points/model/alpha";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readCookie } from "@/features/points/server/http";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
/** POST {email, handle?, wallet?}: puts the address on the closed-alpha list and queues the confirmation mail. */
export async function POST(req: Request) {
  const ip = clientIp(req);
  if (!allow("alpha:" + ip, 1, 0.1, 5)) return Response.json({ error: "Too many tries. Wait a minute." }, { status: 429, headers });
  let b: { email?: unknown; handle?: unknown; wallet?: unknown };
  try { b = await req.json(); } catch { return Response.json({ error: "bad json" }, { status: 400, headers }); }
  const email = cleanEmail(b.email);
  if (!email) return Response.json({ error: "That does not look like an email address." }, { status: 400, headers });
  const wallet = typeof b.wallet === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(b.wallet) ? b.wallet : null;
  try {
    alphaJoin(email, { handle: cleanHandle(b.handle), wallet, ref: readCookie(req, "et_ref") || null, ip });
    const c = alphaCounts();
    // the same answer for a new and a known address
    return Response.json({ ok: true, seats: c.seats, left: c.left, mail: false, approvalRequired: true }, { headers });
  } catch (e) { return Response.json({ error: String((e as Error).message) }, { status: 429, headers }); }
}
