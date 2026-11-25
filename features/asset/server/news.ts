import { publicResource } from "../../../lib/server/public-resource.ts";
import { bingLink, searchFor, splitPublisher } from "@/features/asset/model/newsfilter";
import { decodeEntities } from "@/lib/entities";
import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { shared } from "../../../lib/server/shared";
import { cap } from "@/lib/bounded";

export interface Headline {
  title: string;
  source: string;
  time: number;
  url: string;
  image: string | null;
  symbols: string[];
}

const FEEDS: { source: string; url: string }[] = [
  { source: "Cointelegraph", url: "https://cointelegraph.com/rss" },
  // without the trailing slash: with it CoinDesk answers 308 first (checked from the server, 17 Nov)
  { source: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss" },
  { source: "Decrypt", url: "https://decrypt.co/feed" },
  { source: "The Block", url: "https://www.theblock.co/rss.xml" },
  // added for the news front (each answered with items from here, 18 Nov): crypto reporting, DeFi, and the stock market
  { source: "DL News", url: "https://www.dlnews.com/arc/outboundfeeds/rss/" },
  { source: "The Defiant", url: "https://thedefiant.io/api/feed" },
  { source: "Bitcoin Magazine", url: "https://bitcoinmagazine.com/feed" },
  { source: "MarketWatch", url: "https://feeds.content.dowjones.io/public/rss/mw_topstories" },
  { source: "Yahoo Finance", url: "https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC&region=US&lang=en-US" },
];

const box = shared("headlines", () => ({ cache: null as { at: number; items: Headline[] } | null }));

function text(block: string, tag: string) {
  const cdata = new RegExp(`<${tag}[^>]*>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>`, "i").exec(block);
  if (cdata) return decode(cdata[1].trim());
  const plain = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block);
  return plain ? decode(plain[1].replace(/<[^>]+>/g, "").trim()) : "";
}

function decode(s: string) { return decodeEntities(s); }

function imageOf(block: string): string | null {
  const media = block.match(/<media:(?:content|thumbnail)[^>]+url=["']([^"']+)["']/i)?.[1];
  const enclosure = block.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]*>/i)?.[1];
  const tag = decode(block).match(/<img[^>]+src=["'](https:[^"']+)["']/i)?.[1];
  const img = media || enclosure || tag || "";
  return /^https:\/\//i.test(img) ? img : null;
}

function parse(xml: string, source: string): Headline[] {
  const chunks = xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  const out: Headline[] = [];
  for (const block of chunks) {
    const title = text(block, "title");
    const link = text(block, "link") || (block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] || "");
    const when = text(block, "pubDate") || text(block, "published") || text(block, "updated");
    const time = Date.parse(when);
    if (!title || !link || !Number.isFinite(time)) continue;
    out.push({ title, source, time, url: link, image: imageOf(block), symbols: [] });
  }
  return out;
}

export async function headlines(): Promise<Headline[]> {
  if (box.cache && Date.now() - box.cache.at < 120_000) return box.cache.items;
  const batches = await Promise.all(FEEDS.map(async (feed) => {
    try {
      const r = await fetch(feed.url, { cache: "no-store", signal: AbortSignal.timeout(8000), headers: { "user-agent": "everytick/1.0" } });
      if (!r.ok) return [];
      return parse(await r.text(), feed.source);
    } catch { return []; }
  }));
  const seen = new Set<string>();
  const items = batches.flat().filter((item) => {
    const key = item.url || item.title;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => b.time - a.time).slice(0, 400);
  box.cache = { at: Date.now(), items };
  return items;
}

const ALIAS: Record<string, string[]> = {
  SOL: ["Solana"],
  BTC: ["Bitcoin"],
  ETH: ["Ethereum"],
  NVDA: ["NVIDIA", "Nvidia"],
  AAPL: ["Apple"],
  TSLA: ["Tesla"],
  AMZN: ["Amazon"],
  MSFT: ["Microsoft"],
  META: ["Meta Platforms"],
  GOOGL: ["Alphabet", "Google"],
  GOLD: ["gold"],
  SILVER: ["silver"],
  EURUSD: ["euro"],
  GBPUSD: ["sterling", "pound"],
  USDJPY: ["yen"],
};

export function needlesFor(symbol: string, name: string) {
  const words = [symbol, name, ...(ALIAS[symbol] || [])].map((s) => s.trim()).filter((s) => s.length >= 3);
  return [...new Set(words)];
}

export function mentions(title: string, symbol: string, name: string) {
  return needlesFor(symbol, name).some((word) => new RegExp("\\b" + word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(title));
}

export function matchNews(items: Headline[], symbol: string, name: string) {
  return items.filter((item) => item.symbols.includes(symbol) || mentions(item.title, symbol, name)).slice(0, 40);
}

const thumbDir = process.env.NEWS_CACHE || "/opt/everytick-terminal/data/news-thumbs";
const known = new Map<string, { file: string; type: string }>();

export function thumbId(url: string) {
  return createHash("sha256").update(url).digest("hex").slice(0, 24);
}

export async function attachImages(items: Headline[]) {
  const pending = items.filter((item) => !item.image || !item.image.startsWith("/api/")).slice(0, 4);
  await Promise.all(pending.map(async (item) => {
    try {
      const page = await publicResource(item.url, { bytes: 160_000, timeout: 4000, accept: "text/html", prefix: true });
      if (!page || !/html/i.test(page.type)) return;
      const html = page.bytes.toString("utf8");
      const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1]
        || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)?.[1]
        || "";
      if (/^https:\/\//i.test(og)) item.image = og;
    } catch { /* the logo stands in */ }
  }));
  await Promise.all(items.map(async (item) => {
    if (!item.image || item.image.startsWith("/api/")) return;
    const id = await storeThumb(item.url, item.image);
    item.image = id ? "/api/live/news/thumb?id=" + id : null;
  }));
  return items;
}

async function newsImage(url: string) {
  const image = await publicResource(url, { bytes: 8_000_000, timeout: 5000, accept: "image/*" });
  return image && image.bytes.length >= 400 && image.type.startsWith("image/") ? image.bytes : null;
}

async function storeThumb(articleUrl: string, imageUrl: string) {
  const id = thumbId(articleUrl);
  if (known.has(id)) return id;
  try {
    const buf = await newsImage(imageUrl);
    if (!buf) return null;
    const out = await small(buf);
    if (!out) return null;
    await mkdir(thumbDir, { recursive: true });
    const file = path.join(thumbDir, id + ".webp");
    await writeFile(file, out);
    known.set(id, { file, type: "image/webp" });
    return id;
  } catch {
    return null;
  }
}

/**
 * A story's picture is drawn at most 72×48 (scout.css .story img), yet was stored and served as published: up to
 * 2.5 MB, 631 KB seen on one board (17 Nov audit). It is now made 240×160 webp (3× the largest drawing) when stored,
 * and a picture stored before that is made so the first time it is read.
 */
const THUMB_W = 240, THUMB_H = 160;
async function small(buf: Buffer): Promise<Buffer | null> {
  try {
    const sharp = (await import("sharp")).default;
    return await sharp(buf, { animated: false, limitInputPixels: 50_000_000 }).rotate().resize(THUMB_W, THUMB_H, { fit: "cover", position: "attention" }).webp({ quality: 72 }).toBuffer();
  } catch { return null; }
}
/** the front's lead pictures: 960×540, made from the publisher's own picture when a story leads */
export async function storeWide(articleUrl: string, imageUrl: string): Promise<string | null> {
  const id = thumbId(articleUrl), file = path.join(thumbDir, id + "-w.webp");
  try { await readFile(file); return id; } catch { /* not made yet */ }
  try {
    const buf = await newsImage(imageUrl);
    if (!buf) return null;
    const sharp = (await import("sharp")).default;
    const out = await sharp(buf, { animated: false, limitInputPixels: 50_000_000 }).rotate().resize(960, 540, { fit: "cover", position: "attention" }).webp({ quality: 74 }).toBuffer();
    await mkdir(thumbDir, { recursive: true });
    await writeFile(file, out);
    return id;
  } catch { return null; }
}
export async function readWide(id: string): Promise<Buffer | null> {
  try { return await readFile(path.join(thumbDir, id + "-w.webp")); } catch { return null; }
}
export async function readThumb(id: string): Promise<{ buf: Buffer; type: string } | null> {
  const hit = known.get(id);
  if (hit) return { buf: await readFile(hit.file), type: hit.type };
  const webp = path.join(thumbDir, id + ".webp");
  for (const ext of ["webp", "jpg", "png"]) {
    const file = path.join(thumbDir, id + "." + ext);
    let buf: Buffer;
    try { buf = await readFile(file); } catch { continue; /* try the next type */ }
    // already made small: served as it is
    if (ext === "webp" && buf.length <= 40_000) { known.set(id, { file, type: "image/webp" }); return { buf, type: "image/webp" }; }
    const out = await small(buf);
    if (!out) { const type = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg"; known.set(id, { file, type }); return { buf, type }; }
    await writeFile(webp, out);
    if (file !== webp) await unlink(file).catch(() => undefined);
    cap(known.set(id, { file: webp, type: "image/webp" }), 20_000);
    return { buf: out, type: "image/webp" };
  }
  return null;
}

/**
 * A news search for one subject (features/asset/model/newsfilter.ts decides what to ask for), from three places:
 * Google News, Bing News, and for a company Yahoo Finance's feed for its ticker.
 *
 * Google answers our servers with 429 and a "Sorry" page once they ask too often (seen from the primary, 17 Nov:
 * the first search 200 with 106 items, the next one refused). Every subject on every screen used to ask Google
 * directly, so most searches came back empty and only the three crypto feeds were left: a share showed crypto
 * headlines. Now Google is asked at most once every few seconds, a refusal stops asking it for a quarter of an
 * hour, and Bing and Yahoo, which did not refuse, carry the search meanwhile.
 */
export async function symbolFeed(symbol: string, name: string, token = false): Promise<Headline[]> {
  const subject = { symbol, name: token ? name : needlesFor(symbol, name)[1] || name || symbol, token };
  const q = searchFor(subject);
  const [g, b, y] = await Promise.all([googleFeed(q), bingFeed(q), token ? Promise.resolve([]) : yahooFeed(symbol)]);
  return [...g, ...b, ...y].map((item) => ({ ...item, symbols: [symbol] }));
}

const gate = shared("news-google", () => ({ next: 0, until: 0 }));
const GOOGLE_GAP_MS = 4000, GOOGLE_REST_MS = 15 * 60_000;
async function googleFeed(q: string): Promise<Headline[]> {
  const now = Date.now();
  if (now < gate.until || now < gate.next) return [];
  gate.next = now + GOOGLE_GAP_MS;
  try {
    const r = await fetch("https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=en-US&gl=US&ceid=US:en", { signal: AbortSignal.timeout(5000), headers: { "user-agent": "everytick/1.0" } });
    const body = r.ok ? await r.text() : "";
    if (r.status === 429 || r.status === 503 || /<title>Sorry/i.test(body.slice(0, 600))) { gate.until = Date.now() + GOOGLE_REST_MS; return []; }
    return parse(body, "News").map((item) => { const { title, publisher } = splitPublisher(item.title); return { ...item, title, source: publisher || item.source }; });
  } catch { return []; }
}

async function bingFeed(q: string): Promise<Headline[]> {
  try {
    const r = await fetch("https://www.bing.com/news/search?q=" + encodeURIComponent(q) + "&format=rss&setlang=en-US", { signal: AbortSignal.timeout(5000), headers: { "user-agent": "everytick/1.0" } });
    if (!r.ok) return [];
    // item by item, so each keeps its own publisher (parse skips items it cannot date)
    const blocks = (await r.text()).match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
    return blocks.flatMap((b) => parse(b, text(b, "News:Source") || "News").map((item) => ({ ...item, url: bingLink(item.url) })));
  } catch { return []; }
}

const siteName = (url: string) => { try { const h = new URL(url).hostname.replace(/^www\./, ""); return /(^|\.)yahoo\.com$/.test(h) ? "Yahoo Finance" : h; } catch { return ""; } };
async function yahooFeed(ticker: string): Promise<Headline[]> {
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(ticker)) return [];
  try {
    const r = await fetch("https://feeds.finance.yahoo.com/rss/2.0/headline?s=" + encodeURIComponent(ticker) + "&region=US&lang=en-US", { signal: AbortSignal.timeout(5000), headers: { "user-agent": "everytick/1.0" } });
    // the feed links to each story at its publisher and names none: the publisher's site is its name here
    return r.ok ? parse(await r.text(), "Yahoo Finance").map((h) => ({ ...h, source: siteName(h.url) || h.source })) : [];
  } catch { return []; }
}
