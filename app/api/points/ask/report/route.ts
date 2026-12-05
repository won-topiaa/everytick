/**
 * Ask (features/ask): "this answer looks wrong". Keeps the question, the answer, the reason and the data the answer
 * was written from (features/ask/server/reports.ts); nothing about who reported it.
 */
import { allow, clientIp } from "@/lib/server/ratelimit";
import { saveReport } from "@/features/ask/server/reports";
import { alphaRefuse } from "@/features/points/server/alphapass";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const clean = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, max) : "");

export async function POST(req: Request) {
  const denied = alphaRefuse(req);
  if (denied) return denied;
  if (!allow("askr:" + clientIp(req), 1, 1 / 30, 5)) return Response.json({ error: "Thanks, that's enough reports for now." }, { status: 429 });
  const b = await req.json().catch(() => null) as Record<string, unknown> | null;
  const id = clean(b?.id, 12), answer = clean(b?.answer, 4000);
  if (!/^[0-9a-f-]{12}$/.test(id) || !answer) return Response.json({ error: "Nothing to report." }, { status: 400 });
  const ok = await saveReport(id, answer, clean(b?.reason, 200), clean(b?.question, 500));
  return ok ? Response.json({ ok: true }) : Response.json({ error: "The report could not be saved." }, { status: 503 });
}
