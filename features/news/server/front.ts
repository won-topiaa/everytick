/**
 * The news engine. It runs by itself, every two minutes, whether or not anyone is reading: every feed's headlines,
 * a picture found for each story that came without one (the article's own og:image, six at a time, each article
 * asked once), every picture stored small, the lead and the two after it stored large, and the front arranged
 * (features/news/model/front.ts). A reader is handed the last finished front from memory, at once; a restart
 * serves the one kept on disk until the first pass is done. Before this the front was built when asked for, and
 * a story's picture was looked for four at a time on the reader's request.
 */
import "server-only";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { attachImages, headlines, storeWide, thumbId, type Headline } from "@/features/asset/server/news";
import { buildFront, type Front } from "@/features/news/model/front";
import { peekLive } from "@/features/perps/server/live";

const EVERY_MS = 120_000, OG_AT_ONCE = 6;
const STORE = path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "news-front.json");
const G = globalThis as { __etNewsFront?: { at: number; front: Front | null; busy: Promise<Front> | null; orig: Map<string, string>; asked: Set<string>; started: boolean; passMs: number } };
const S = G.__etNewsFront ??= { at: 0, front: null, busy: null, orig: new Map(), asked: new Set(), started: false, passMs: 0 };

/** the article's own picture, for stories whose feed gave none; each article is asked once */
async function findPictures(items: Headline[]) {
  const want = items.filter((h) => !h.image && !S.asked.has(h.url));
  for (let i = 0; i < want.length; i += OG_AT_ONCE) {
    await Promise.all(want.slice(i, i + OG_AT_ONCE).map(async (h) => {
      S.asked.add(h.url);
      try {
        const r = await fetch(h.url, { signal: AbortSignal.timeout(5000), headers: { "user-agent": "everytick/1.0" } });
        if (!r.ok) return;
        const html = (await r.text()).slice(0, 120_000);
        const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)?.[1] || "";
        if (/^https:\/\//i.test(og)) h.image = og.replace(/&amp;/g, "&");
      } catch { /* the story goes without a picture */ }
    }));
  }
  if (S.asked.size > 6000) S.asked = new Set([...S.asked].slice(-3000));
}

/** the markets a headline can name: this process's own when it has them, else asked of the web process beside it */
const WEB = process.env.WEB_URL || "http://127.0.0.1:" + (process.env.ET_ROLE ? "3110" : process.env.PORT || "3000");
let lastMarkets: { symbol: string; name?: string | null }[] = [];
async function listed() {
  const own = [...(peekLive()?.markets.values() || [])].map((m) => ({ symbol: m.symbol, name: m.name }));
  if (own.length) return own;
  try {
    const j = await fetch(WEB + "/api/live/markets", { signal: AbortSignal.timeout(4000) }).then((r) => r.json()) as { markets?: { symbol: string; name?: string }[] };
    if (Array.isArray(j.markets) && j.markets.length) lastMarkets = j.markets.map((m) => ({ symbol: m.symbol, name: m.name }));
  } catch { /* the last list stands */ }
  return lastMarkets;
}

async function build(): Promise<Front> {
  const t0 = Date.now();
  const raw = (await headlines()).slice(0, 220);
  await findPictures(raw);
  // the publisher's own picture address, kept before it is swapped for our small copy
  for (const h of raw) if (h.image && /^https:\/\//.test(h.image)) { S.orig.set(h.url, h.image); if (S.orig.size > 3000) S.orig.delete(S.orig.keys().next().value as string); }
  await attachImages(raw);
  const markets = await listed();
  const front = buildFront(raw, markets, Date.now());
  await Promise.all([front.lead, ...front.top.slice(0, 2)].map(async (s) => {
    const from = s && S.orig.get(s.url);
    if (s && from && (await storeWide(s.url, from))) s.wide = "/api/live/news/thumb?id=" + thumbId(s.url) + "&w=1";
  }));
  S.passMs = Date.now() - t0;
  void mkdir(path.dirname(STORE), { recursive: true }).then(() => writeFile(STORE, JSON.stringify(front))).catch(() => undefined);
  return front;
}
const pass = () => (S.busy ??= build().then((f) => { S.front = f; S.at = Date.now(); return f; }).finally(() => { S.busy = null; }));

/** started with the server (instrumentation.ts); safe to call again */
export function startNewsEngine() {
  if (S.started) return;
  S.started = true;
  void readFile(STORE, "utf8").then((t) => { if (!S.front) S.front = JSON.parse(t) as Front; }).catch(() => undefined).finally(() => { void pass().catch(() => undefined); });
  setInterval(() => { void pass().catch(() => undefined); }, EVERY_MS).unref?.();
}

/** the last finished front, at once; only the very first reader of a fresh server waits for a pass */
export async function newsFront(): Promise<Front> {
  startNewsEngine();
  return S.front || pass();
}
export const newsEngineStatus = () => ({ at: S.at, passMs: S.passMs, stories: S.front ? S.front.top.length + S.front.sections.reduce((n, s) => n + s.stories.length, 0) + (S.front.lead ? 1 : 0) : 0 });
