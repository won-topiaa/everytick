/**
 * Talk (features/community): GET a room's posts; POST a post, a like, a report or a delete. Posting needs the
 * wallet session every signed-in screen uses (et_session); what the wallet holds of a token is read from the
 * chain here, at the moment of posting. Under /api/points/ so the CDN passes the POST to the web primary.
 */
import { rpc } from "@/lib/server/rpc";
import { ROLE, WORKER_URL } from "@/lib/server/role";
import { sessionFrom } from "@/features/points/server/http";
import { addPost, listPosts, postLimit, removeOwn, report, samePost, toggleLike } from "@/features/community/server/db";
import { isRoom, refusePost, tidy } from "@/features/community/model/talk";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  if (!allow("talk:" + clientIp(req), 1, 5, 30)) return Response.json({ error: "rate limited" }, { status: 429 });
  const q = new URL(req.url).searchParams;
  const room = q.get("room");
  if (!isRoom(room)) return Response.json({ error: "room" }, { status: 400 });
  const me = sessionFrom(req);
  const before = Number(q.get("before")) || null;
  return Response.json({ me, posts: listPosts(room, me, q.get("sort") === "top" ? "top" : "new", before) }, { headers: { "cache-control": "no-store" } });
}

/** what the wallet holds of a token now, in tokens and dollars (our token service's price) */
async function holding(wallet: string, mint: string, self: string): Promise<{ held: number | null; usd: number | null }> {
  try {
    const r = await rpc<{ value: { account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }[] }>("getTokenAccountsByOwner", [wallet, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }], 6000);
    const held = r.value.reduce((s, a) => s + (a.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
    if (!held) return { held: 0, usd: 0 };
    const t = await fetch((ROLE === "web" ? WORKER_URL : self) + "/api/tokens/" + mint, { cache: "no-store", signal: AbortSignal.timeout(4000) }).then((x) => x.json()).catch(() => null) as { price?: number } | null;
    return { held, usd: t?.price ? held * t.price : null };
  } catch { return { held: null, usd: null }; }
}

export async function POST(req: Request) {
  const me = sessionFrom(req);
  if (!me) return Response.json({ error: "Sign in with your wallet to post." }, { status: 401 });
  if (!allow("talkw:" + clientIp(req), 1, 1, 10)) return Response.json({ error: "Slow down a little." }, { status: 429 });
  const b = await req.json().catch(() => null) as { action?: string; room?: string; body?: string; post?: number } | null;
  const post = Number(b?.post);
  if (b?.action === "like" && post > 0) return Response.json({ liked: toggleLike(post, me) });
  if (b?.action === "report" && post > 0) { report(post, me); return Response.json({ ok: true }); }
  if (b?.action === "delete" && post > 0) return Response.json({ ok: removeOwn(post, me) });
  const room = b?.room;
  if (!isRoom(room)) return Response.json({ error: "Pick a token or a market." }, { status: 400 });
  const body = tidy(String(b?.body || ""));
  const bad = refusePost(body) || postLimit(me) || (samePost(me, room, body) ? "You already posted that here." : null);
  if (bad) return Response.json({ error: bad }, { status: 400 });
  const h = room.startsWith("t:") ? await holding(me, room.slice(2), new URL(req.url).origin) : { held: null, usd: null };
  const id = addPost(room, me, body, h.held, h.usd);
  return Response.json({ ok: true, id });
}
