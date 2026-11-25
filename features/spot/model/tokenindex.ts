/** Two-character postings bound lookup to matching symbol/name prefixes. Full mint
 * addresses are case sensitive and are looked up directly in the registry. */
export type TokenIdentity = { id: string; symbol: string; name: string };
const fold = (s: string) => s.normalize("NFKC").toLowerCase().trim();
function terms(t: TokenIdentity): string[] {
  const name = fold(t.name || ""), symbol = fold(t.symbol || "");
  return [symbol, name, ...name.split(/[^\p{L}\p{N}]+/u)].filter(Boolean);
}
export class TokenNameIndex {
  private postings = new Map<string, Set<string>>();
  private keys = new Map<string, string[]>();

  set(t: TokenIdentity) {
    const keys = [...new Set(terms(t).map((term) => term.slice(0, 2)))];
    const previous = this.keys.get(t.id);
    if (previous?.length === keys.length && previous.every((key, i) => key === keys[i])) return;
    this.delete(t.id);
    this.keys.set(t.id, keys);
    for (const key of keys) {
      const bucket = this.postings.get(key) || new Set<string>();
      bucket.add(t.id);
      this.postings.set(key, bucket);
    }
  }

  delete(id: string) {
    for (const key of this.keys.get(id) || []) {
      const bucket = this.postings.get(key);
      bucket?.delete(id);
      if (!bucket?.size) this.postings.delete(key);
    }
    this.keys.delete(id);
  }

  find<T extends TokenIdentity>(query: string, read: (id: string) => T | undefined): T[] {
    const q = fold(query), result: T[] = [];
    for (const id of this.postings.get(q.slice(0, 2)) || []) {
      const t = read(id);
      if (t && terms(t).some((term) => term.startsWith(q))) result.push(t);
    }
    return result;
  }
}
