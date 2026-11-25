/**
 * Where tokens launch: the day's launches split by launchpad, for the Tokens page's header bar and its filter.
 * The server counts by the launchpad's own key; a token that went straight to a DEX pool has none and is counted
 * under "dex".
 */
export interface PadShare { key: string; name: string; count: number; share: number }

const NAMES: Record<string, string> = {
  "pump.fun": "pump.fun", dex: "No launchpad", "met-dbc": "Meteora DBC", "raydium-launchlab": "Raydium LaunchLab",
  pumpswap: "PumpSwap", "letsbonk.fun": "letsbonk", stonkfun: "stonk.fun", "bags.fun": "bags.fun",
};
const ALIASES = new Map([
  ["stonk.fun", "stonkfun"], ["stonkfun", "stonkfun"],
  ["meteora dbc", "met-dbc"], ["meteora-dbc", "met-dbc"], ["met-dbc", "met-dbc"],
  ["raydium launchlab", "raydium-launchlab"], ["launchlab", "raydium-launchlab"], ["raydium-launchlab", "raydium-launchlab"],
]);
export function canonicalPad(value?: string | null) {
  const key = value?.trim();
  return key ? ALIASES.get(key.toLowerCase()) ?? key : null;
}
export const padName = (key: string) => Object.hasOwn(NAMES, key) ? NAMES[key] : key;

// Raydium-owned PlatformConfig with on-chain name StonkFun and website www.stonkfun.xyz.
export const STONK_PLATFORM = "6BwHHDg3u1854jC8PDLXvR4spTcLNaoBxLJNGC4nTESt";
export function launchOrigin(raw: { launchpad?: string; metaLaunchpad?: string; partnerConfig?: string }, previous?: string | null) {
  const next = canonicalPad(raw.launchpad) ?? canonicalPad(raw.metaLaunchpad);
  if (raw.partnerConfig === STONK_PLATFORM && (next === "raydium-launchlab" || !next)) return "stonkfun";
  if (!next) return canonicalPad(previous);
  if (next === "raydium-launchlab" && (previous === "stonkfun" || previous === "letsbonk.fun")) return previous;
  if (next === "met-dbc" && previous === "bags.fun") return previous;
  return next;
}

// The list of origins is independent of how many segments fit in the share bar.
export function padOptions(counts?: Record<string, number>, selected?: string | null) {
  const keys = Object.keys(counts ?? {}).sort((a, b) => (counts![b] - counts![a]) || a.localeCompare(b));
  if (selected && selected !== OTHER && !keys.includes(selected)) keys.push(selected);
  return keys.map(key => ({ value: key, label: padName(key) }));
}
/** the key a token is counted under */
export const padOf = (launchpad: string | null | undefined) => canonicalPad(launchpad) ?? "dex";
export const OTHER = "other";

/**
 * The largest `top` launchpads by count and one "Other" for the rest, shares of the whole adding to 1.
 * A launchpad under half a percent is not worth a segment nobody can see: it goes to Other however few there are.
 */
export function padSplit(by: Record<string, number> | null | undefined, top = 5): PadShare[] {
  const rows = Object.entries(by || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((s, [, n]) => s + n, 0);
  if (!total) return [];
  const out: PadShare[] = [];
  let rest = 0;
  for (const [key, count] of rows) {
    if (out.length < top && count / total >= 0.005) out.push({ key, name: padName(key), count, share: count / total });
    else rest += count;
  }
  if (rest) out.push({ key: OTHER, name: "Other", count: rest, share: rest / total });
  return out;
}

/** Does a token belong to the chosen segment? `named` are the keys that have a segment of their own. */
export function inPad(launchpad: string | null | undefined, chosen: string | null, named: string[]): boolean {
  if (!chosen) return true;
  const key = padOf(launchpad);
  return chosen === OTHER ? !named.includes(key) : key === chosen;
}

// A change of launchpad or risk tier has its own request and cache entry.
export function tokenListUrl(launches: boolean, pad: string | null, risk: string) {
  const query = new URLSearchParams();
  const origin = canonicalPad(pad);
  if (launches && origin) query.set("pad", origin);
  if (risk !== "all") query.set("risk", risk);
  const params = query.toString();
  return "/api/tokens/" + (launches ? "pulse" : "trending") + (params ? "?" + params : "");
}
