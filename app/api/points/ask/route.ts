/**
 * Ask (features/ask): a question about the stock on screen, answered by Claude Haiku as it writes. The answer comes
 * back as lines of JSON: first {"id", "news", "left"} (the question's id for a report, the headlines the answer may
 * use with their links, the wallet's questions left today), then {"t": "..."} pieces of text, then {"sources"} (web
 * pages a search used), {"note": "..."} or {"error": "..."}, then {"done": true}. A refusal is {"error", "code"}.
 * Signed-in wallets only (et_session). Under /api/points/ so the CDN passes the POST to the web primary.
 */
import { allow, clientIp } from "@/lib/server/ratelimit";
import { shared } from "@/lib/server/shared";
import { answer, askReady, failure, gather, newMeter, resolveSubject, MODEL, type AskInput } from "@/features/ask/server/ask";
import { begin, settle, status, type Refusal } from "@/features/ask/server/budget";
import { AnswerCache, cacheKey } from "@/features/ask/server/cache";
import { safeUrl } from "@/features/ask/server/cost";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { sessionFrom } from "@/features/points/server/http";
import { ASK_MAX, HISTORY_TURNS, isKorean, refuseQuestion } from "@/features/ask/model/facts";
import { remember } from "@/features/ask/server/reports";
import { PeriodUnavailable, checkCustom, checkRange } from "@/features/ask/model/studies";
import { checkDrawings } from "@/features/ask/model/context";
import { createHash } from "node:crypto";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const clean = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");
const answers = shared("askAnswers", () => new AnswerCache());
const NO_STORE = { "cache-control": "no-store" };

const REFUSED: Record<Refusal | "signin" | "burst", [number, string]> = {
  signin: [401, "Connect and sign in with your wallet to ask."],
  burst: [429, "You've asked a lot just now. Try again in five minutes."],
  wallet: [429, "You've used today's questions. They reset at 00:00 UTC."],
  day: [429, "The assistant has answered all it can today. It is back at 00:00 UTC."],
  month: [429, "The assistant has reached this month's limit. It is back on the 1st (UTC)."],
  busy: [429, "The assistant is busy. Try again in a moment."],
};
const refused = (code: keyof typeof REFUSED, left?: number) => Response.json({ error: REFUSED[code][1], code, ...(left != null ? { left } : {}) }, { status: REFUSED[code][0], headers: NO_STORE });

/** whether the assistant is on here (the trade view shows the Ask tab only then), and what this wallet has left */
export function GET(req: Request) {
  if (alphaRefuse(req) || !askReady()) return Response.json({ ready: false }, { headers: NO_STORE });
  const me = sessionFrom(req);
  try {
    const s = status(me);
    return Response.json({ ready: true, signedIn: !!me, left: me ? s.left : null, max: s.max, closed: s.closed }, { headers: NO_STORE });
  } catch (e) {
    console.error("[ask-budget]", e instanceof Error ? e.name : "unavailable");
    return Response.json({ ready: false }, { headers: NO_STORE });
  }
}

const PERIOD_ERRORS: Record<string, string> = {
  empty: "Set both the start and the end of the period.",
  order: "The period's start must come before its end.",
  future: "The period cannot end in the future.",
  early: "The period starts too early.",
  short: "The period is too short: make it at least a few minutes.",
  long: "The period is too long: about five years of daily candles at most.",
};

export async function POST(req: Request) {
  const denied = alphaRefuse(req);
  if (denied) return denied;
  if (!askReady()) return Response.json({ error: "The assistant is not set up on this server yet." }, { status: 503 });
  const wallet = sessionFrom(req);
  if (!wallet) return refused("signin");
  const raw = await req.text();
  if (raw.length > 32_768) return Response.json({ error: "The question is too large." }, { status: 413 });
  let b: Record<string, unknown> | null;
  try { b = JSON.parse(raw); } catch { return Response.json({ error: "Invalid question." }, { status: 400 }); }
  const mint = clean(b?.mint, 44), question = clean(b?.question, ASK_MAX + 1);
  const bad = refuseQuestion(question);
  if (!MINT.test(mint)) return Response.json({ error: "Open a token first." }, { status: 400 });
  if (bad) return Response.json({ error: bad }, { status: 400 });
  // a period the user set: checked before anything is counted, and refused (never swapped) when it cannot be read
  const chartInterval = Math.min(604_800, Math.max(1, Math.round(Number(b?.interval)) || 3600));
  const nowSec = Math.floor(Date.now() / 1000);
  const set = (b?.range as { kind?: unknown } | null)?.kind === "custom" ? checkCustom(b!.range, chartInterval, nowSec) : null;
  if (set && !set.ok) return Response.json({ error: PERIOD_ERRORS[set.error], code: "period-" + set.error }, { status: 400 });
  // five questions at once, then one more every five minutes, per wallet and per address
  if (!allow("askw:" + wallet, 1, 1 / 300, 5) || !allow("ask:" + clientIp(req), 1, 1 / 300, 5)) return refused("burst");
  let subject;
  try { subject = await resolveSubject(mint); }
  catch (e) {
    console.warn("[ask-catalog]", e instanceof Error ? e.name : "unavailable");
    return Response.json({ error: "The stock list is unavailable. Try again later." }, { status: 503 });
  }
  if (!subject) return Response.json({ error: "Ask is available only for listed stocks and Pre-IPO companies." }, { status: 400 });
  const interval = set?.ok ? set.interval : chartInterval;
  const q: AskInput = {
    mint,
    interval,
    // only the two ends of the period come from the browser; every figure is computed here from our candles
    range: set?.ok ? set.range : checkRange(b?.range, interval, nowSec),
    subject,
    question,
    history: (Array.isArray(b?.history) ? b!.history as { role?: unknown; text?: unknown }[] : [])
      .filter((h) => (h.role === "user" || h.role === "assistant") && typeof h.text === "string" && h.text.trim())
      .slice(-HISTORY_TURNS)
      .map((h) => ({ role: h.role as "user" | "assistant", text: clean(h.text, 2000) })),
  };
  // the API wants turns to start with a question
  while (q.history.length && q.history[0].role !== "user") q.history.shift();
  const ko = isKorean(q.question);
  let gathered;
  // the asker's own: the signed-in wallet only; drawings live in their browser and are checked, never trusted
  try { gathered = await gather(q, ko ? "KST" : "UTC", { wallet, drawings: checkDrawings(b?.drawings, Math.floor(Date.now() / 1000)) }); }
  catch (e) {
    if (e instanceof PeriodUnavailable) return Response.json({ error: "There are no candles for this token in the period you set.", code: "period-nodata", earliest: e.earliest, latest: e.latest }, { status: 422 });
    console.warn("[ask-data]", e instanceof Error ? e.name : "unavailable");
    return Response.json({ error: "The chart data is unavailable. Try again later." }, { status: 503 });
  }
  const { data, personal, mine, news, lastCandle, applied } = gathered;
  // a set period may have been read on a longer interval than asked (the one whose history reaches it)
  if (applied && q.range?.kind === "custom") q.interval = applied.interval;
  // links only from our news search, only https addresses with no user name in them
  const links = news.map((h) => ({ title: h.title, source: h.source ?? null, time: h.time ?? null, url: safeUrl(h.url) ? h.url : null }));
  const key = q.history.length ? null : cacheKey({ ko, question: q.question, mint, interval: q.interval, lastCandle, range: q.range ? q.range.kind + ":" + q.range.from + "-" + q.range.to : "latest",
    owner: mine ? createHash("sha256").update("ask-owner:" + wallet).digest("hex").slice(0, 24) : null,
    headlines: createHash("sha256").update(JSON.stringify(news.map((h) => [h.title, h.time ?? null]))).digest("hex").slice(0, 16) });
  const hit = key ? answers.get(key) : null;

  let taken: { hold: number; day: string; left: number } | null = null;
  if (!hit) {
    try {
      const r = begin(wallet);
      if (!r.ok) return refused(r.why, r.left);
      taken = r;
    } catch (e) {
      console.error("[ask-budget]", e instanceof Error ? e.name : "unavailable");
      return Response.json({ error: "The assistant's usage limit is unavailable." }, { status: 503 });
    }
  }
  let left = taken?.left;
  if (left == null) { try { left = status(wallet).left; } catch { left = undefined; } }

  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (o: object) => { try { ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n")); } catch { /* closed */ } };
      // a report keeps the shared DATA only, never the asker's own lines
      const id = remember({ mint: q.mint, symbol: q.subject.symbol, interval: q.interval, question: q.question, data });
      send({ id, news: links, left: left ?? null, period: applied });
      if (hit) {
        // the same opening question a moment ago: the same answer, free
        send({ t: hit.text });
        if (hit.sources.length) send({ sources: hit.sources });
        if (hit.note) send({ note: hit.note });
        send({ done: true, cached: true });
        try { ctrl.close(); } catch { /* closed */ }
        return;
      }
      const meter = newMeter();
      let text = "", note: string | null = null, ok = false;
      try {
        for await (const part of answer(q, data, req.signal, meter, MODEL, personal)) {
          if (part.text != null) { text += part.text; send({ t: part.text }); }
          else { note = part.note ?? null; send({ note: part.note }); }
        }
        ok = true;
        if (meter.sources.length) send({ sources: meter.sources });
      } catch (e) {
        console.warn("[ask-answer]", e instanceof Error ? e.name : "request failed");
        if (!req.signal.aborted) send({ error: failure(e) });
      } finally {
        try { settle(taken!, wallet, meter.usd); }
        catch (e) { console.error("[ask-budget]", e instanceof Error ? e.name : "unavailable"); }
        console.info("[ask-cost]", MODEL, meter.usd.toFixed(5), meter.sources.length ? "searched" : "data-only");
        if (ok && key && text.trim() && !meter.cut && !meter.searchFailed) answers.put(key, { text, note, sources: meter.sources });
        send({ done: true, incomplete: meter.cut });
        try { ctrl.close(); } catch { /* closed */ }
      }
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
