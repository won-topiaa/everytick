/**
 * One request for the same address at the same moment.
 *
 * A board is made of blocks that each ask for what they show, and several show the same thing: measured on the
 * live terminal on 2026-11-14, one page load asked for the same candles five times and the same whale list four
 * times. Here the blocks that ask for an address while a request for it is on its way share that request, and
 * for a short while afterwards its answer. Nothing is kept longer than the caller says is fresh.
 *
 * The answer is one object handed to every caller: read it, do not change it.
 */
type Entry = { p: Promise<unknown>; done: number | null };

export function makeShared(load: (url: string) => Promise<unknown>, now: () => number = Date.now) {
  const held = new Map<string, Entry>();
  return function get<T>(url: string, freshMs = 0): Promise<T> {
    const e = held.get(url), t = now();
    // on its way: share it. Answered: share the answer while it is fresh.
    if (e && (e.done === null || t - e.done < freshMs)) return e.p as Promise<T>;
    const entry: Entry = { p: load(url), done: null };
    held.set(url, entry);
    entry.p.then(() => { entry.done = now(); }, () => { if (held.get(url) === entry) held.delete(url); });   // a failure is not handed on
    if (held.size > 300) for (const [k, v] of held) if (v.done !== null && t - v.done > 60_000) held.delete(k);
    return entry.p as Promise<T>;
  };
}
