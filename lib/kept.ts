/**
 * The browser's last answer for a read, kept for the page's life.
 *
 * A board is rebuilt when it is shown again (Os.tsx keys the workspace by board), so every block on it read its data
 * from nothing and drew an empty frame until the server answered: Earn and Points took one to three seconds each time
 * (owner, 16 Nov: "moving between boards is slow"). With this, a block shown again draws what it last had at once and
 * reads the newer answer behind it. Reads asked for at the same moment share one request: the Points and Referral
 * blocks of one board each asked /api/points/me twice, four requests that each synced the wallet's fills.
 */
type Entry = { at: number; value: unknown };
const last = new Map<string, Entry>();
const flight = new Map<string, Promise<unknown>>();

/** What this key last answered, or undefined. */
export function kept<T>(key: string): T | undefined {
  return last.get(key)?.value as T | undefined;
}

/**
 * Reads `key` with `read`. Answers at once without a request when the last answer is younger than `fresh` ms, and
 * joins a request already under way for the same key. A failed read keeps the last answer and is passed on.
 */
export function keep<T>(key: string, read: () => Promise<T>, fresh = 0, now = Date.now): Promise<T> {
  const had = last.get(key);
  if (had && fresh > 0 && now() - had.at < fresh) return Promise.resolve(had.value as T);
  const going = flight.get(key);
  if (going) return going as Promise<T>;
  const p = read().then((value) => { last.set(key, { at: now(), value }); return value; }).finally(() => { flight.delete(key); });
  flight.set(key, p);
  return p;
}

/** For tests. */
export function forgetKept() { last.clear(); flight.clear(); }
