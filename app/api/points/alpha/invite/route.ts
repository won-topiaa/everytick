import { matchesSecret } from "@/lib/server/secret";
import { readObjectBody } from "@/lib/server/request-body";
import { alphaInvite, alphaList } from "@/features/points/server/alpha";
export const dynamic = "force-dynamic";

function isAdmin(req: Request): boolean {
  const key = (process.env.ALPHA_SECRET || "").trim();
  const got = req.headers.get("x-alpha-admin") || "";
  return key.length >= 32 && matchesSecret(got, key);
}

/** Operator view: list pending waitlist requests and approved testers. */
export async function GET(req: Request) {
  if (!isAdmin(req)) return new Response("not found", { status: 404 });
  return Response.json(alphaList(), { headers: { "cache-control": "no-store" } });
}

/**
 * Operator approval endpoint (requires x-alpha-admin = ALPHA_SECRET):
 * - {"emails": ["a@b.com"], "dry": false}  -> approve specific email(s) & send invite email
 * - {"emails": ["a@b.com"], "create": true, "dry": false} -> add & immediately approve VIP email
 * - {"emails": ["a@b.com"], "resend": true, "dry": false} -> resend invite email to already-approved tester
 * - {"limit": 5, "dry": false}             -> approve next 5 pending requests in FIFO order
 * - {"dry": true}                          -> preview only (default)
 */
export async function POST(req: Request) {
  if (!isAdmin(req)) return new Response("not found", { status: 404 });
  let dry = true;
  let emails: string[] | undefined;
  let limit: number | undefined;
  let resend = false;
  let create = false;
  if (req.body) {
    const input = await readObjectBody<{ dry?: boolean; emails?: unknown; limit?: unknown; resend?: boolean; create?: boolean }>(req, 16_384);
    if (!input.ok) return Response.json({ error: "Invalid request." }, { status: input.status });
    dry = input.value.dry !== false;
    if (Array.isArray(input.value.emails)) {
      emails = input.value.emails.filter((e): e is string => typeof e === "string").slice(0, 200);
    }
    if (typeof input.value.limit === "number" && Number.isFinite(input.value.limit)) {
      limit = Math.floor(input.value.limit);
    }
    resend = input.value.resend === true;
    create = input.value.create === true;
  }
  return Response.json(alphaInvite(dry, { emails, limit, resend, create }), { headers: { "cache-control": "no-store" } });
}
