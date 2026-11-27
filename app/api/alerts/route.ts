import { sessionFrom } from "@/features/points/server/http";
import { allow } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";
import { readRuleSpec } from "@/features/alerts/chartrules";
import { alertsOf, createAlert, eventsOf } from "@/features/alerts/server/db";
import { chatsOf } from "@/features/telegram/server/db";
import { live, matchSymbol } from "@/features/perps/server/live";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const no = (message: string, status: number) => Response.json({ ok: false, message }, { status, headers: { "cache-control": "no-store" } });

/** The signed-in wallet's chart alerts, their recent firings, and whether a Telegram chat will hear them. */
export async function GET(req: Request) {
  const wallet = sessionFrom(req);
  if (!wallet) return no("Sign in to keep alerts on the server.", 401);
  if (!allow("alerts:" + wallet, 1, 2, 20)) return no("Too many requests. Try again shortly.", 429);
  return Response.json({ ok: true, alerts: alertsOf(wallet), events: eventsOf(wallet), telegramLinked: chatsOf(wallet).length > 0 },
    { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const wallet = sessionFrom(req);
  if (!wallet) return no("Sign in to keep alerts on the server.", 401);
  if (!allow("alerts-write:" + wallet, 1, 0.5, 10)) return no("Too many changes. Try again shortly.", 429);
  const body = await readObjectBody<Record<string, unknown>>(req, 8 * 1024);
  if (!body.ok) return no("That request is not an alert.", body.status);
  const read = readRuleSpec(body.value);
  if (!read.ok) return no(read.error, 400);
  const symbol = matchSymbol(read.spec.symbol);
  if (!live().markets.has(symbol)) return no("That market is not traded here.", 400);
  const made = createAlert(wallet, { ...read.spec, symbol });
  if (!made.ok) return no(made.error, 409);
  return Response.json({ ok: true, alert: made.rule }, { status: 201, headers: { "cache-control": "no-store" } });
}
