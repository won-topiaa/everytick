import { opsAllowed } from "@/features/ops/server/engine";
export const dynamic = "force-dynamic";
/**
 * The watchdog's alerts by mail, when ALERT_EMAIL is set on this host (terminal.env): POST {subject, text} with the
 * operator key. Through Resend, like the alpha mails; at most 30 a day so a flapping part cannot flood the inbox.
 */
const g = globalThis as unknown as { __etOpsMail?: { day: string; n: number } };
export async function POST(req: Request) {
  if (!opsAllowed(req)) return new Response("not found", { status: 404 });
  const to = (process.env.ALERT_EMAIL || "").trim(), key = (process.env.RESEND_API_KEY || "").trim();
  if (!to || !key) return Response.json({ sent: false, why: "no ALERT_EMAIL or RESEND_API_KEY here" });
  const day = new Date().toISOString().slice(0, 10);
  const c = (g.__etOpsMail = g.__etOpsMail?.day === day ? g.__etOpsMail : { day, n: 0 });
  if (c.n >= 30) return Response.json({ sent: false, why: "30 alerts already mailed today" });
  const b = (await req.json().catch(() => ({}))) as { subject?: string; text?: string };
  const text = String(b.text || "").slice(0, 4000);
  if (!text) return Response.json({ sent: false, why: "empty" }, { status: 400 });
  c.n++;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", signal: AbortSignal.timeout(8000), headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify({ from: process.env.ALERT_FROM || "everytick ops <ops@everytick.xyz>", to: [to], subject: String(b.subject || text.split("\n")[0]).slice(0, 140), text }),
  }).catch(() => null);
  return Response.json({ sent: !!r?.ok });
}
