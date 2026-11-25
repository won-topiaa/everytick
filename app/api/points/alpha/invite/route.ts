import { matchesSecret } from "@/lib/server/secret";
import { readObjectBody } from "@/lib/server/request-body";
import { alphaInvite } from "@/features/points/server/alpha";
export const dynamic = "force-dynamic";
/**
 * The operator's button: give everyone on the list a seat in sign-up order, codes to the first ALPHA_SEATS, and
 * queue their mails. Needs the header x-alpha-admin = ALPHA_SECRET (run on the server itself). {"dry": true} counts.
 */
export async function POST(req: Request) {
  const key = (process.env.ALPHA_SECRET || "").trim(), got = req.headers.get("x-alpha-admin") || "";
  const ok = key.length >= 32 && matchesSecret(got, key);
  if (!ok) return new Response("not found", { status: 404 });
  let dry = true;
  if (req.body) {
    const input = await readObjectBody<{ dry?: boolean }>(req, 1024);
    if (!input.ok) return Response.json({ error: "Invalid request." }, { status: input.status });
    dry = input.value.dry !== false;
  }
  return Response.json(alphaInvite(dry), { headers: { "cache-control": "no-store" } });
}
