/**
 * Token icons: fetched once server-side (several IPFS gateways, pump.fun's CDN first), resized to 96px webp
 * and cached on disk, so the browser never waits on ipfs.io or a hotlink-blocking host.
 */
import { createHash } from "crypto";
import { mkdir, readFile, writeFile, stat } from "fs/promises";
import path from "path";
import { publicResource } from "../../../lib/server/public-resource.ts";
import { cap } from "../../../lib/bounded.ts";

const dir = process.env.TOKEN_ICON_CACHE || path.join(process.env.DATA_DIR || "/opt/everytick-terminal/data", "token-icons");
const SIZE = 96;
const TTL_MS = 7 * 24 * 3600_000;
const NEG_TTL_MS = 10 * 60_000; // remember failures briefly so a dead URL isn't hammered
const inflight = new Map<string, Promise<Buffer | null>>();
const negative = new Map<string, number>();

export function iconId(url: string) { return createHash("sha256").update(url).digest("hex").slice(0, 24); }

/** Candidate URLs for one icon reference: ipfs://, gateway URLs and plain https. */
export function candidates(url: string, depth = 0): string[] {
  if (depth > 3 || url.length > 8192) return [];
  // a CID as a path (ipfs://, …/ipfs/<cid>) or as a subdomain gateway's host (<cid>.ipfs.nftstorage.link — that
  // gateway closed in 2024, and vSOL's logo still points at it): either way any gateway serves it
  const m = url.match(/(?:ipfs:\/\/|\/ipfs\/)([A-Za-z0-9]{40,100})(\/[^?#]*)?/) || url.match(/^https?:\/\/([a-z0-9]{40,100})\.ipfs\.[^/?#]+(\/[^?#]*)?/i);
  if (m) {
    const cid = m[1] + (m[2] || "");
    return [
      `https://pump.mypinata.cloud/ipfs/${cid}?img-width=${SIZE}&img-dpr=2&img-onerror=redirect`,
      `https://ipfs.io/ipfs/${cid}`,
      `https://cloudflare-ipfs.com/ipfs/${cid}`,
      `https://gateway.pinata.cloud/ipfs/${cid}`,
      `https://dweb.link/ipfs/${cid}`,
      `https://nftstorage.link/ipfs/${cid}`,
    ];
  }
  if (url.startsWith("ar://")) return [`https://arweave.net/${url.slice(5)}`];
  if (/^https?:\/\//i.test(url)) {
    // A creator pasted a page that wraps the picture (Google Lens' "search by image" link, an image proxy) instead
    // of the picture: the picture is the address in its url= parameter. Seen on launches of 16 Nov 2026; the icon
    // store answered 404 for them and the boards showed letters.
    try {
      const inner = new URL(url).searchParams.get("url") || new URL(url).searchParams.get("imgurl");
      if (inner && /^https?:\/\//i.test(inner) && inner !== url) return [...candidates(inner, depth + 1), url];
    } catch { /* not a URL we can read: asked as it is */ }
    return [url];
  }
  return [];
}

async function download(url: string, visited = new Set<string>()): Promise<Buffer | null> {
  if (visited.size >= 3 || visited.has(url)) return null;
  visited.add(url);
  for (const cand of candidates(url)) {
    try {
      const resource = await publicResource(cand, { bytes: 8_000_000, timeout: 4500, accept: "image/*,*/*;q=0.5" });
      if (!resource || resource.bytes.length < 100) continue;
      const { type, bytes: buf } = resource;
      if (!type.startsWith("image/") && !looksLikeImage(buf)) {
        // some metadata URIs point at JSON that in turn names the image
        try { const j = JSON.parse(buf.toString("utf8")) as { image?: string }; if (typeof j.image === "string") return download(j.image, visited); } catch { /* not json */ }
        continue;
      }
      return buf;
    } catch { /* next gateway */ }
  }
  return null;
}

function looksLikeImage(b: Buffer) {
  return (b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0x47 && b[1] === 0x49) || (b.subarray(0, 4).toString() === "RIFF") || b.subarray(0, 60).toString("utf8").includes("<svg");
}

async function toWebp(buf: Buffer): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  return sharp(buf, { animated: false, limitInputPixels: 50_000_000 }).rotate().resize(SIZE, SIZE, { fit: "cover", position: "centre" }).webp({ quality: 82 }).toBuffer();
}

/** Returns the cached webp for an icon URL, downloading and resizing it on first use. null = unavailable. */
export async function icon(url: string): Promise<Buffer | null> {
  const id = iconId(url);
  const file = path.join(dir, id + ".webp");
  try {
    const st = await stat(file);
    if (Date.now() - st.mtimeMs < TTL_MS) return readFile(file);
  } catch { /* miss */ }
  const neg = negative.get(id);
  if (neg && Date.now() - neg < NEG_TTL_MS) return null;
  const running = inflight.get(id);
  if (running) return running;
  const job = (async () => {
    try {
      const raw = await download(url);
      if (!raw) { cap(negative.set(id, Date.now()), 20_000); return null; }
      const out = await toWebp(raw).catch(() => null);
      if (!out) { cap(negative.set(id, Date.now()), 20_000); return null; }
      await mkdir(dir, { recursive: true });
      await writeFile(file, out);
      return out;
    } finally { inflight.delete(id); }
  })();
  inflight.set(id, job);
  return job;
}

/** Fire-and-forget prefetch so the icon is on disk by the time the card renders. */
export function prefetch(url: string | null | undefined) {
  if (!url) return;
  const id = iconId(url);
  if (inflight.has(id)) return;
  const neg = negative.get(id);
  if (neg && Date.now() - neg < NEG_TTL_MS) return;
  if (done.has(id)) return;
  // background fetches are a courtesy: a bounded queue, a few at a time, dropped when it is full
  if (queue.length >= 300) return;
  queue.push(url);
  pump();
}
const done = new Set<string>();
const queue: string[] = [];
let active = 0;
function pump() {
  while (active < 6 && queue.length) {
    const url = queue.shift()!;
    active++;
    void icon(url).catch(() => null).finally(() => { active--; done.add(iconId(url)); if (done.size > 50_000) done.clear(); pump(); });
  }
}

const MINT_SAFE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function mintIconCached(mint: string): Promise<Buffer | null> {
  if (!MINT_SAFE.test(mint)) return null;
  const file = path.join(dir, "mint-" + mint + ".webp");
  try {
    const st = await stat(file);
    if (Date.now() - st.mtimeMs < TTL_MS) return readFile(file);
  } catch { /* miss */ }
  return null;
}

export async function saveMintIconCache(mint: string, buf: Buffer): Promise<void> {
  if (!MINT_SAFE.test(mint) || !buf.length) return;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "mint-" + mint + ".webp"), buf);
  } catch { /* ignore */ }
}

export function prefetchMint(mint: string, url: string | null | undefined) {
  if (!url || !MINT_SAFE.test(mint)) return;
  const key = "m:" + mint;
  if (done.has(key)) return;
  done.add(key);
  if (done.size > 50_000) done.clear();
  void icon(url)
    .then((buf) => (buf ? saveMintIconCache(mint, buf) : undefined))
    .catch(() => undefined);
}
