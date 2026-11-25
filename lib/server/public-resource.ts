import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { publicIp } from "../../features/asset/model/evidence.ts";

export function publicUrl(input: string, httpsOnly = false): URL | null {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" && (httpsOnly || url.protocol !== "http:")) return null;
    if (url.username || url.password || url.port) return null;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !publicIp(host)) return null;
    return url;
  } catch { return null; }
}

const lookup: import("node:net").LookupFunction = (host, options, callback) => {
  dns.lookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    const allowed = addresses.filter(row => publicIp(row.address));
    if (!allowed.length) return callback(new Error("No public destination"), "", 0);
    if (options.all) callback(null, allowed);
    else callback(null, allowed[0].address, allowed[0].family);
  });
};

interface Options { bytes: number; timeout: number; accept: string; prefix?: boolean; httpsOnly?: boolean }
type Resource = { url: string; type: string; bytes: Buffer };
type Hop = Resource | { location: string } | null;

function readHop(url: URL, options: Options, signal: AbortSignal): Promise<Hop> {
  return new Promise(resolve => {
    const get = url.protocol === "https:" ? https.get : http.get;
    const req = get(url, { lookup, agent: false, signal, headers: { accept: options.accept, "user-agent": "Mozilla/5.0 (compatible; everytick/1.0)" } }, res => {
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        resolve({ location: res.headers.location }); res.destroy(); return;
      }
      if (status !== 200 || (!options.prefix && Number(res.headers["content-length"]) > options.bytes)) {
        resolve(null); res.destroy(); return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => resolve({ url: url.href, type: res.headers["content-type"] ?? "", bytes: Buffer.concat(chunks, size) });
      res.on("data", (chunk: Buffer) => {
        if (chunk.length > options.bytes - size) {
          if (options.prefix) { chunks.push(chunk.subarray(0, options.bytes - size)); size = options.bytes; finish(); }
          else resolve(null);
          res.destroy(); return;
        }
        chunks.push(chunk); size += chunk.length;
      });
      res.on("end", finish);
      res.on("error", () => resolve(null));
      res.on("aborted", () => resolve(null));
    });
    req.on("error", () => resolve(null));
  });
}

/** Each redirect uses the same time budget and a fresh, validated socket lookup. */
export async function publicResource(input: string, options: Options): Promise<Resource | null> {
  const signal = AbortSignal.timeout(options.timeout);
  let url = publicUrl(input, options.httpsOnly);
  for (let hop = 0; url && hop <= 3; hop++) {
    const result = await readHop(url, options, signal);
    if (!result || "bytes" in result) return result;
    try { url = publicUrl(new URL(result.location, url).href, options.httpsOnly); }
    catch { return null; }
  }
  return null;
}
