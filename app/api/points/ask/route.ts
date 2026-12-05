/**
 * Ask (features/ask): a question about the token on screen, answered by Claude Haiku as it writes. The answer comes
 * back as lines of JSON: first {"id", "news"} (the question's id for a report, and the headlines the answer may use,
 * with their links), then {"t": "..."} pieces of text, then {"note": "..."} or {"error": "..."}, then {"done": true}.
 * Under /api/points/ so the CDN passes the POST to the web primary.
 */
import { allow, clientIp } from "@/lib/server/ratelimit";
import { answer, askReady, failure, gather, resolveSubject, takeDaily, type AskInput } from "@/features/ask/server/ask";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { ASK_MAX, HISTORY_TURNS, isKorean, refuseQuestion } from "@/features/ask/model/facts";
import { remember } from "@/features/ask/server/reports";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const clean = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");

/** whether the assistant is on here: the trade view shows the Plaza tab only then */
export function GET(req: Request) {
  return Response.json({ ready: !alphaRefuse(req) && askReady() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const denied = alphaRefuse(req);
  if (denied) return denied;
  if (!askReady()) return Response.json({ error: "The assistant is not set up on this server yet." }, { status: 503 });
  const raw = await req.text();
  if (raw.length > 32_768) return Response.json({ error: "The question is too large." }, { status: 413 });
  let b: Record<string, unknown> | null;
  try { b = JSON.parse(raw); } catch { return Response.json({ error: "Invalid question." }, { status: 400 }); }
  const mint = clean(b?.mint, 44), question = clean(b?.question, ASK_MAX + 1);
  const bad = refuseQuestion(question);
  if (!MINT.test(mint)) return Response.json({ error: "Open a token first." }, { status: 400 });
  if (bad) return Response.json({ error: bad }, { status: 400 });
  // ten questions at once, then one more every two minutes, per address
  if (!allow("ask:" + clientIp(req), 1, 1 / 120, 10)) return Response.json({ error: "You've asked a lot just now. Try again in a couple of minutes." }, { status: 429 });
  let subject;
  try { subject = await resolveSubject(mint); }
  catch (e) {
    console.warn("[ask-catalog]", e instanceof Error ? e.name : "unavailable");
    return Response.json({ error: "The stock list is unavailable. Try again later." }, { status: 503 });
  }
  if (!subject) return Response.json({ error: "Ask is available only for listed stocks and Pre-IPO companies." }, { status: 400 });
  try {
    if (!takeDaily()) return Response.json({ error: "The assistant has answered all it can today. It is back at 00:00 UTC." }, { status: 429 });
  } catch (e) {
    console.error("[ask-budget]", e instanceof Error ? e.name : "unavailable");
    return Response.json({ error: "The assistant's usage limit is unavailable." }, { status: 503 });
  }
  const q: AskInput = {
    mint,
    interval: Math.min(604_800, Math.max(1, Math.round(Number(b?.interval)) || 3600)),
    subject,
    question,
    history: (Array.isArray(b?.history) ? b!.history as { role?: unknown; text?: unknown }[] : [])
      .filter((h) => (h.role === "user" || h.role === "assistant") && typeof h.text === "string" && h.text.trim())
      .slice(-HISTORY_TURNS)
      .map((h) => ({ role: h.role as "user" | "assistant", text: clean(h.text, 2000) })),
  };
  // the API wants turns to start with a question
  while (q.history.length && q.history[0].role !== "user") q.history.shift();

  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (o: object) => { try { ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n")); } catch { /* closed */ } };
      try {
        const { data, news } = await gather(q, isKorean(q.question) ? "KST" : "UTC");
        const id = remember({ mint: q.mint, symbol: q.subject.symbol, interval: q.interval, question: q.question, data });
        // links only from our news search, only web addresses
        const links = news.map((h) => ({ title: h.title, source: h.source ?? null, time: h.time ?? null, url: typeof h.url === "string" && /^https?:\/\//.test(h.url) ? h.url : null }));
        send({ id, news: links });
        for await (const part of answer(q, data, req.signal)) send(part.text != null ? { t: part.text } : { note: part.note });
      } catch (e) {
        console.warn("[ask-answer]", e instanceof Error ? e.name : "request failed");
        if (!req.signal.aborted) send({ error: failure(e) });
      } finally {
        send({ done: true });
        try { ctrl.close(); } catch { /* closed */ }
      }
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
