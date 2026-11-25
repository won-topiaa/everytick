/**
 * The trader's starred markets (tested): the row at the top of a board. Pressing one puts the whole board on it.
 * It replaced the four colour groups (A–D, then coloured dots) after the owner found them hard to read and to use
 * (16 Nov 2026): people know a watchlist; nobody knew what group C meant.
 *
 * Kept per device, in order, perps by symbol and tokens by their id (tk:<mint>), at most MAX.
 */
export const DEFAULT_FAVS = ["SOL", "BTC", "ETH", "HYPE"];
export const MAX_FAVS = 16;

export function readFavs(raw: string | null | undefined): string[] {
  if (raw == null) return [...DEFAULT_FAVS];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [...DEFAULT_FAVS];
    return [...new Set(v.filter((x): x is string => typeof x === "string" && /^(tk:)?[A-Za-z0-9._-]{1,48}$/.test(x)))].slice(0, MAX_FAVS);
  } catch { return [...DEFAULT_FAVS]; }
}
/** added at the end; already there: unchanged; full: the oldest makes room */
export function addFav(list: string[], id: string): string[] {
  if (!id || list.includes(id)) return list;
  const next = [...list, id];
  return next.length > MAX_FAVS ? next.slice(next.length - MAX_FAVS) : next;
}
export const removeFav = (list: string[], id: string) => list.filter((x) => x !== id);
/** moved to sit where `to` is (drag to reorder) */
export function moveFav(list: string[], id: string, to: number): string[] {
  const i = list.indexOf(id); if (i < 0) return list;
  const rest = list.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, id);
  return rest;
}
