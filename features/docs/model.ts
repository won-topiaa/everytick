/**
 * The docs' shape and the small pure things around it: finding a page, its neighbours, search, and the one inline
 * markup the text uses (**strong**, `code`, [a link](/docs/…)). The text itself is content.ts.
 */
export type Block = string | { steps: string[] } | { list: string[] } | { note: string } | { table: { head: string[]; rows: string[][] } } | { code: string; label: string };
export interface DocSection { id: string; title: string; body: Block[] }
export interface DocPage { slug: string; title: string; lead: string; sections: DocSection[] }
export interface DocGroup { title: string; pages: DocPage[] }

export const DOCS_BASE = "/docs";
export const hrefOf = (slug: string) => (slug ? DOCS_BASE + "/" + slug : DOCS_BASE);
export const pagesOf = (groups: DocGroup[]) => groups.flatMap((g) => g.pages);
export function findPage(groups: DocGroup[], slug: string): DocPage | null { return pagesOf(groups).find((p) => p.slug === slug) || null; }
export function groupOf(groups: DocGroup[], slug: string): DocGroup | null { return groups.find((g) => g.pages.some((p) => p.slug === slug)) || null; }
/** The page before and the page after, in reading order. */
export function neighbours(groups: DocGroup[], slug: string): { prev: DocPage | null; next: DocPage | null } {
  const all = pagesOf(groups), i = all.findIndex((p) => p.slug === slug);
  return { prev: i > 0 ? all[i - 1] : null, next: i >= 0 && i < all.length - 1 ? all[i + 1] : null };
}

export type Inline = { t: "text" | "strong" | "code"; v: string } | { t: "link"; v: string; href: string };
/** A paragraph's text as pieces. A link is kept only when it stays on this site (/…) or is https; anything else is plain text. */
export function inline(text: string): Inline[] {
  const out: Inline[] = [], re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let at = 0, m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > at) out.push({ t: "text", v: text.slice(at, m.index) });
    if (m[1] != null) out.push({ t: "strong", v: m[1] });
    else if (m[2] != null) out.push({ t: "code", v: m[2] });
    else if (/^\/(?!\/)|^https:\/\//.test(m[4])) out.push({ t: "link", v: m[3], href: m[4] });
    else out.push({ t: "text", v: m[3] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ t: "text", v: text.slice(at) });
  return out;
}
const plain = (text: string) => inline(text).map((x) => x.v).join("");
const wordsOf = (b: Block): string => typeof b === "string" ? plain(b) : "steps" in b ? b.steps.map(plain).join(" ") : "list" in b ? b.list.map(plain).join(" ") : "note" in b ? plain(b.note) : "code" in b ? b.label : [...b.table.head, ...b.table.rows.flat()].map(plain).join(" ");

export interface Hit { slug: string; title: string; section: string | null; id: string | null; where: string }
/** Search: every word typed must be in the page's title, a section's title or its text. Titles first. */
export function searchDocs(groups: DocGroup[], q: string, max = 8): Hit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const has = (s: string) => { const t = s.toLowerCase(); return words.every((w) => t.includes(w)); };
  const top: Hit[] = [], rest: Hit[] = [];
  for (const g of groups) for (const p of g.pages) {
    if (has(p.title + " " + p.lead)) top.push({ slug: p.slug, title: p.title, section: null, id: null, where: g.title });
    for (const s of p.sections) {
      if (has(s.title)) top.push({ slug: p.slug, title: p.title, section: s.title, id: s.id, where: g.title });
      else if (has(s.title + " " + s.body.map(wordsOf).join(" "))) rest.push({ slug: p.slug, title: p.title, section: s.title, id: s.id, where: g.title });
    }
  }
  return [...top, ...rest].slice(0, max);
}
/** Every link the text makes to another docs page: for the test that none is broken. */
export function linksIn(groups: DocGroup[]): { from: string; href: string }[] {
  const out: { from: string; href: string }[] = [];
  const take = (from: string, text: string) => { for (const x of inline(text)) if (x.t === "link") out.push({ from, href: x.href }); };
  for (const p of pagesOf(groups)) { take(p.slug, p.lead); for (const s of p.sections) for (const b of s.body) { if (typeof b === "string") take(p.slug, b); else if ("steps" in b) b.steps.forEach((t) => take(p.slug, t)); else if ("list" in b) b.list.forEach((t) => take(p.slug, t)); else if ("note" in b) take(p.slug, b.note); else if ("code" in b) { /* code is copied as it is, not read for links */ } else b.table.rows.flat().forEach((t) => take(p.slug, t)); } }
  return out;
}
