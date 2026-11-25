/** Headlines for a panel: see pickStories. */
export interface Story { title: string; source: string; time: number; url: string }

/**
 * Newest first, one row per story. The search returns the same headline once per outlet that carried it, each
 * with " - Outlet" on the end: the ending is cut (the outlet is shown under the headline) and repeats are dropped.
 * A headline is only a link when it is a web address.
 */
export function pickStories(all: Story[], rows: number): Story[] {
  const seen = new Set<string>(), out: Story[] = [];
  for (const s of all.filter((x) => x && typeof x.url === "string" && /^https?:\/\//.test(x.url) && typeof x.title === "string" && x.title.trim()).sort((a, b) => (b.time || 0) - (a.time || 0))) {
    const title = s.title.replace(/\s+[-–—|]\s+[^-–—|]{2,40}$/, "").trim() || s.title.trim();
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...s, title });
    if (out.length >= rows) break;
  }
  return out;
}

