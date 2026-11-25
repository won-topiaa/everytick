/**
 * Your own names for wallets you watch. Kept on this device; a name is yours and is never sent anywhere.
 * Pure: the wallet block (features/workspace/WalletW.tsx) reads and writes the storage.
 */
export interface WalletTag { address: string; name: string; at: number }
export const isAddress = (s: unknown): s is string => typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
export const MAX_TAGS = 50, MAX_NAME = 24;

export function readTags(raw: string | null | undefined): WalletTag[] {
  let j: unknown = null;
  try { j = raw ? JSON.parse(raw) : null; } catch { j = null; }
  if (!Array.isArray(j)) return [];
  const seen = new Set<string>(), out: WalletTag[] = [];
  for (const t of j) {
    const a = (t as WalletTag)?.address, n = typeof (t as WalletTag)?.name === "string" ? (t as WalletTag).name.trim().slice(0, MAX_NAME) : "";
    if (!isAddress(a) || !n || seen.has(a)) continue;
    seen.add(a); out.push({ address: a, name: n, at: Number((t as WalletTag).at) || 0 });
  }
  return out.slice(0, MAX_TAGS);
}

/** Name a wallet, rename it, or (an empty name) stop watching it. The newest comes first; the oldest gives way past the limit. */
export function setTag(tags: WalletTag[], address: string, name: string, now = Date.now()): WalletTag[] {
  if (!isAddress(address)) return tags;
  const rest = tags.filter((t) => t.address !== address), clean = name.trim().slice(0, MAX_NAME);
  return clean ? [{ address, name: clean, at: now }, ...rest].slice(0, MAX_TAGS) : rest;
}
export const tagOf = (tags: WalletTag[], address: string) => tags.find((t) => t.address === address)?.name ?? null;
