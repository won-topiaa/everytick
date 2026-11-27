import { sessionFrom } from "@/features/points/server/http";
import { allow } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";
import { readRuleSpec } from "@/features/alerts/chartrules";
import { alertOf, deleteAlert, moveAlertDrawing, setAlertStatus } from "@/features/alerts/server/db";
import { ACTIVE_PER_WALLET } from "@/features/alerts/chartrules";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const no = (message: string, status: number) => Response.json({ ok: false, message }, { status, headers: { "cache-control": "no-store" } });
const ID = /^[A-Za-z0-9_-]{4,40}$/;

/** { status: "active" | "paused" } turns it on or off; { source } moves a drawing alert to where the line is now. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const wallet = sessionFrom(req);
  if (!wallet) return no("Sign in first.", 401);
  if (!allow("alerts-write:" + wallet, 1, 0.5, 10)) return no("Too many changes. Try again shortly.", 429);
  const { id } = await ctx.params;
  if (!ID.test(id)) return no("No such alert.", 404);
  const body = await readObjectBody<Record<string, unknown>>(req, 8 * 1024);
  if (!body.ok) return no("That request is not a change.", body.status);
  const was = alertOf(wallet, id);
  if (!was) return no("No such alert.", 404);
  if (body.value.source !== undefined) {
    // read as the same rule with the new line, so the drawing is checked like a new one
    const read = readRuleSpec({ symbol: was.symbol, interval: was.interval, condition: was.condition, check: was.check, frequency: was.frequency, note: was.note, source: body.value.source });
    if (!read.ok || read.spec.source.kind !== "drawing") return no(read.ok ? "That is not a drawing." : read.error, 400);
    const moved = moveAlertDrawing(wallet, id, read.spec.source);
    if (moved === "full") return no(ACTIVE_PER_WALLET + " alerts are already on. Pause or remove one first.", 409);
    return moved ? Response.json({ ok: true, alert: moved }) : no("That alert watches another drawing.", 409);
  }
  const status = body.value.status;
  if (status !== "active" && status !== "paused") return no("Say active or paused.", 400);
  const r = setAlertStatus(wallet, id, status);
  if (r === "full") return no(ACTIVE_PER_WALLET + " alerts are already on. Pause or remove one first.", 409);
  return r ? Response.json({ ok: true, alert: r }) : no("No such alert.", 404);
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const wallet = sessionFrom(req);
  if (!wallet) return no("Sign in first.", 401);
  if (!allow("alerts-write:" + wallet, 1, 0.5, 10)) return no("Too many changes. Try again shortly.", 429);
  const { id } = await ctx.params;
  if (!ID.test(id) || !deleteAlert(wallet, id)) return no("No such alert.", 404);
  return Response.json({ ok: true });
}
