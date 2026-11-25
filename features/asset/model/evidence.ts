/**
 * Evidence about a token that lives off-chain: what its website actually links to and whether a repository
 * it shows is really its own. Pure helpers (parsing and address checks) — the fetching is in features/scout/server/intel.ts.
 *
 * Everything read from a token's website is untrusted text. It is reduced to a few facts here (links found,
 * a cleaned title) and never handed to a model.
 */
import type { SiteFacts } from "../../scout/model/intel.ts";

/** True for an address on the public internet. Anything private, loopback, link-local or special is refused. */
export function publicIp(ip: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([a, b, Number(v4[3]), Number(v4[4])].some((n) => n > 255)) return false;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;                 // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || b === 0)) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;       // carrier-grade NAT
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && Number(v4[3]) === 100))) return false;
    if (a === 192 && b === 88 && Number(v4[3]) === 99) return false;
    if (a === 203 && b === 0 && Number(v4[3]) === 113) return false;
    return true;
  }
  // IPv6: only global unicast (2000::/3). That leaves out loopback, link-local, unique-local, multicast
  // and every form of IPv4-mapped address.
  if (!ip.includes(":")) return false;
  const [first, second = ""] = ip.toLowerCase().split(":");
  const subnet = parseInt(second || "0", 16);
  if (first === "2002" || (first === "2001" && (subnet < 0x200 || subnet === 0xdb8))) return false;
  if (first === "3fff" && subnet < 0x1000) return false;
  return /^[23][0-9a-f]{3}$/.test(first);
}

const SOCIAL = /(^|\.)(x\.com|twitter\.com|t\.me|telegram\.me|telegram\.org|discord\.gg|discord\.com|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|reddit\.com|linktr\.ee|pump\.fun|dexscreener\.com|birdeye\.so|solscan\.io|letsbonk\.fun|bags\.fm|believe\.app|medium\.com|wikipedia\.org|google\.com)$/i;
const host = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; } };

/** What a token's "website" link really is: its own site, a repository, or just another social page. */
export function websiteKind(url: string | undefined | null): "site" | "github" | "social" | null {
  const h = url ? host(url) : null;
  if (!h) return null;
  if (h === "github.com") return "github";
  // a page on someone's platform that carries a token address in its URL is a listing, not the token's site
  let listing = false;
  try { const u = new URL(url!); listing = /[1-9A-HJ-NP-Za-km-z]{32,44}/.test(u.pathname + u.search + u.hash); } catch { /* not a url */ }
  return SOCIAL.test(h) || listing ? "social" : "site";
}

const GH_RESERVED = new Set(["features", "about", "login", "join", "sponsors", "topics", "orgs", "marketplace", "pricing", "enterprise", "collections", "trending", "explore", "apps", "settings", "site", "security", "contact", "readme", "customer-stories", "solutions", "resources", "team", "new", "search", "notifications", "issues", "pulls"]);
/** owner / repo out of a GitHub link (repo is null for a profile or organisation link). */
export function githubRef(url: string): { owner: string; repo: string | null } | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.hostname.toLowerCase().replace(/^www\./, "") !== "github.com") return null;
  const [owner, repo] = u.pathname.split("/").filter(Boolean);
  if (!owner || !/^[A-Za-z0-9-]{1,39}$/.test(owner) || GH_RESERVED.has(owner.toLowerCase())) return null;
  const name = repo && /^[A-Za-z0-9._-]{1,100}$/.test(repo) ? repo.replace(/\.git$/, "") : null;
  return { owner, repo: name };
}

// control characters, zero-width and bidi marks, line/paragraph separators
const INVISIBLE = new RegExp("[" + [[0, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202f]].map(([a, b]) => "\\u" + a.toString(16).padStart(4, "0") + "-\\u" + b.toString(16).padStart(4, "0")).join("") + "]", "g");
const clean = (s: string | undefined, max: number) => (s || "").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(INVISIBLE, " ").replace(/\s+/g, " ").trim().slice(0, max) || null;

/** Reduce a page to the handful of facts the classifier uses. */
export function siteFacts(url: string, html: string, mint: string): SiteFacts {
  const page = html.slice(0, 600_000);
  const own = host(url);
  const title = clean(/<title[^>]*>([^<]{0,300})/i.exec(page)?.[1], 120);
  const description = clean(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']{0,400})/i.exec(page)?.[1] || /<meta[^>]+content=["']([^"']{0,400})["'][^>]*name=["']description["']/i.exec(page)?.[1], 200);
  let github: string | null = null, docs: string | null = null, app = false;
  const re = /href\s*=\s*["']([^"'\s>]{1,400})["']/gi;
  let m: RegExpExecArray | null, n = 0;
  while ((m = re.exec(page)) && n++ < 800) {
    let u: URL;
    try { u = new URL(m[1], url); } catch { continue; }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    const h = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!github && h === "github.com" && githubRef(u.href)) { const g = githubRef(u.href)!; github = "https://github.com/" + g.owner + (g.repo ? "/" + g.repo : ""); }
    const related = !!own && (h === own || h.endsWith("." + own) || own.endsWith("." + h));
    if (!docs && (/(^|\.)gitbook\.io$/.test(h) || (related && (/^docs?\./.test(h) || /^\/(docs?|documentation|whitepaper)(\/|$|\.)/i.test(u.pathname))))) docs = u.origin + u.pathname;
    if (!app && related && (/^(app|dapp|trade|play|dashboard)\./.test(h) && h !== own)) app = true;
  }
  return { url, ok: true, mentionsMint: html.includes(mint), title, description, github, docs, app, bytes: html.length };
}
