/**
 * A count beside its noun, in the right number: "1 holder", "2 holders", "1,204 holders".
 * Written once because a page that says "1 holders" in one corner tells the reader nobody read it.
 */
export function noun(n: number, one: string, many?: string): string {
  if (n === 1) return one;
  return many || (/(ch|sh|s|x)$/.test(one) ? one + "es" : one + "s");
}
export function count(n: number, one: string, many?: string): string {
  return n.toLocaleString("en-US") + " " + noun(n, one, many);
}
