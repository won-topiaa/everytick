/**
 * How far back a chart match is searched (owner, 3 Dec 2026: "Matches only searches the chart's first page").
 *
 * A market's first page holds about 2,000 bars (an hourly chart: three months), while the matcher keeps the newest
 * 6,000 (search.ts `prepare`). The older bars are read the way the chart reads them when it is scrolled back
 * (`/api/live/candles?before=`), page after page from the oldest held, until there are enough, the history ends,
 * a page is still being fetched upstream, or the time allowed is used. Whatever was read by then is searched; a
 * page still being fetched is kept by the server for the next search.
 */
import type { Candle } from "./model.ts";

/** the bars a search keeps (search.ts `prepare`) */
export const DEPTH = 6000;
/** no older page is asked for after this long (ms); each page answers within ~2.5 s (`defer=1`) */
export const BUDGET = 5000;

export interface OlderPage { bars: Candle[]; more: boolean; pending?: boolean }

/**
 * The newest page with the older pages before it, oldest first. `read(before)` gives the bars older than `before`
 * (or null when they cannot be read now). Never more pages than needed for `depth` bars, never a bar twice.
 */
export async function deepen(head: Candle[], read: (before: number) => Promise<OlderPage | null>,
  depth = DEPTH, budget = BUDGET, now = () => Date.now()): Promise<Candle[]> {
  const pages: Candle[][] = [];
  const started = now();
  let have = head.length, before = head[0]?.time;
  while (before && have < depth && now() - started < budget) {
    const got = await read(before).catch(() => null);
    if (!got || got.pending) break;
    const cut = before, page = got.bars.filter((b) => b.time < cut).sort((a, b) => a.time - b.time);
    if (!page.length) break;
    pages.unshift(page);
    have += page.length;
    before = page[0].time;
    if (!got.more) break;
  }
  return [...pages.flat(), ...head];
}
