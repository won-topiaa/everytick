/**
 * A cache keyed by what a request names (a mint, a wallet, a market) grows with every new name anyone asks for:
 * random addresses would grow the server's memory without end (17 Nov audit). After each insert, `cap` drops the
 * oldest entries (a Map keeps insertion order) once the map passes `max`, down to 90% of it, so it is not trimmed on
 * every insert.
 */
export function cap<K, V>(m: Map<K, V>, max: number): Map<K, V> {
  if (m.size <= max) return m;
  const drop = m.size - Math.floor(max * 0.9);
  let i = 0;
  for (const k of m.keys()) { if (i++ >= drop) break; m.delete(k); }
  return m;
}
