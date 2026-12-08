import { sessionFrom } from "@/features/points/server/http";
import { allow } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";
import { indicatorReady, readRuleSpec, type Candle } from "@/features/alerts/chartrules";
import { alertsOf, createAlert, eventsOf } from "@/features/alerts/server/db";
import { chatsOf } from "@/features/telegram/server/db";
import { live, matchSymbol } from "@/features/perps/server/live";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const no = (message: string, status: number) => Response.json({ ok: false, message }, { status, headers: { "cache-control": "no-store" } });

/** The signed-in wallet's chart alerts, their recent firings, and whether a Telegram chat will hear them. */
export async function GET(req: Request) {
  const wallet = sessionFrom(req);
  // a read says "not signed in" plainly (as /api/points/me does), so every signed-out page load is not an error
  if (!wallet) return Response.json({ ok: true, signedIn: false, alerts: [], events: [], telegramLinked: false }, { headers: { "cache-control": "no-store" } });
  if (!allow("alerts:" + wallet, 1, 2, 20)) return no("Too many requests. Try again shortly.", 429);
  return Response.json({ ok: true, signedIn: true, alerts: alertsOf(wallet), events: eventsOf(wallet), telegramLinked: chatsOf(wallet).length > 0 },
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
  if (read.spec.source.kind === "indicator") {
    // refuse an indicator that has no value on these bars now (it would wait forever), on the candles the watcher reads
    const candles = await Promise.race([
      live().candles(symbol, read.spec.interval).catch(() => null),
      new Promise<null>((r) => setTimeout(() => r(null), 4000).unref?.()),
    ]) as Candle[] | null;
    const why = candles?.length ? indicatorReady({ ...read.spec, symbol }, candles, Date.now()) : null;
    if (why) return no(why, 400);
  }
  const made = createAlert(wallet, { ...read.spec, symbol });
  if (!made.ok) return no(made.error, 409);
  return Response.json({ ok: true, alert: made.rule }, { status: 201, headers: { "cache-control": "no-store" } });
}
