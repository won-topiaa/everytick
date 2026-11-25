import { alphaCounts, alphaWho } from "@/features/points/server/alpha";
import { readCookie } from "@/features/points/server/http";
import { passOk } from "@/features/points/server/alphapass";
export const dynamic = "force-dynamic";
/** Seats left, and where this browser stands if it opened a confirmation link. */
export function GET(req: Request) {
  try {
    const c = alphaCounts();
    return Response.json({ seats: c.seats, confirmed: c.confirmed, left: c.left, gate: c.gate, me: alphaWho(readCookie(req, "et_alpha") || null), pass: passOk(readCookie(req, "et_alpha")) }, { headers: { "cache-control": "no-store" } });
  } catch { return Response.json({ error: "unavailable" }, { status: 503 }); }
}
