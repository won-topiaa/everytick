/**
 * The venues a trader's terminal uses, and in which order: theirs to set.
 *
 * Everything we have connected is listed here once, by what it is for: perps (Phoenix's order book, the Jupiter
 * and GMX pools), spot (Jupiter's routing across every Solana DEX), earn (Kamino lending, Jupiter Lend's Earn,
 * liquid stake pools, Meteora liquidity).
 * A trader turns a venue off, puts another first, and sets the two things every order of theirs starts from
 * (how far the price may slip, how much to pay the network). Pure: the reading and writing of storage is in
 * features/os/VenuesSheet.tsx, and the perp ticket already starts from the same two stored values.
 *
 * Two rules that are not preferences: a kind keeps at least one venue on (a terminal that cannot trade perps
 * anywhere is broken, not configured), and a venue we do not know is dropped when stored settings are read.
 */
import { TRADE_VENUES } from "../../perps/model/venuetrade.ts";

export type VenueKind = "perps" | "spot" | "earn";
export interface VenueDef { id: string; kind: VenueKind; name: string; model: string; how: string }

export const VENUES: VenueDef[] = [
  ...TRADE_VENUES.map((v) => ({ id: v.id as string, kind: "perps" as const, name: v.name, model: v.model, how: v.how })),
  { id: "jupiter-swap", kind: "spot", name: "Jupiter", model: "router", how: "Auto considers multiple liquidity venues. Each spot quote shows the pools used for your amount." },
  { id: "kamino", kind: "earn", name: "Kamino", model: "lending", how: "Supply a token to earn on it, or borrow against it." },
  { id: "jupiter-lend", kind: "earn", name: "Jupiter Lend", model: "lending", how: "Deposit a token in Jupiter's Earn, or in a vault a curator runs on jup.ag/earn." },
  { id: "stake", kind: "earn", name: "Stake pools", model: "staking", how: "Stake SOL with Jito, Jupiter, Marinade, Sanctum and others, and hold their token while it earns." },
  { id: "meteora", kind: "earn", name: "Meteora", model: "liquidity", how: "Put two tokens in a pool and earn its fees. The mix changes as the price moves." },
];
export const KINDS: { kind: VenueKind; title: string }[] = [{ kind: "perps", title: "Perps" }, { kind: "spot", title: "Spot" }, { kind: "earn", title: "Earn" }];
export const SLIPPAGE_PCT = ["0.1", "0.5", "1", "2"] as const;

export interface VenuePrefs {
  /** venues turned off */
  off: string[];
  /** per kind, the trader's order; a venue not named comes after, in our order */
  order: Partial<Record<VenueKind, string[]>>;
  /** what every order starts from: the same values the perp ticket stores ("et-slippage", "et-speed") */
  slippagePct: string; speed: "standard" | "fast";
}
export const DEFAULTS: VenuePrefs = { off: [], order: {}, slippagePct: "0.5", speed: "standard" };

const known = (id: unknown): id is string => typeof id === "string" && VENUES.some((v) => v.id === id);
const ofKind = (kind: VenueKind) => VENUES.filter((v) => v.kind === kind);

/** Stored settings, made safe: unknown venues dropped, a kind never left with nothing on, values we offer only. */
export function readPrefs(raw: string | null | undefined): VenuePrefs {
  let j: Partial<VenuePrefs> | null = null;
  try { j = raw ? JSON.parse(raw) : null; } catch { j = null; }
  if (!j || typeof j !== "object") return DEFAULTS;
  let off = Array.isArray(j.off) ? [...new Set(j.off.filter(known))] : [];
  for (const { kind } of KINDS) if (ofKind(kind).every((v) => off.includes(v.id))) off = off.filter((id) => !ofKind(kind).some((v) => v.id === id));
  const order: VenuePrefs["order"] = {};
  for (const { kind } of KINDS) {
    const given = (j.order as Record<string, unknown> | undefined)?.[kind];
    if (Array.isArray(given)) order[kind] = [...new Set(given.filter(known))].filter((id) => ofKind(kind).some((v) => v.id === id));
  }
  return {
    off, order,
    slippagePct: (SLIPPAGE_PCT as readonly string[]).includes(String(j.slippagePct)) ? String(j.slippagePct) : DEFAULTS.slippagePct,
    speed: j.speed === "fast" ? "fast" : "standard",
  };
}

/** A kind's venues in the trader's order, each with whether it is on. */
export function venuesOf(prefs: VenuePrefs, kind: VenueKind): (VenueDef & { on: boolean })[] {
  const mine = prefs.order[kind] || [];
  const rank = (id: string) => { const i = mine.indexOf(id); return i < 0 ? mine.length + VENUES.findIndex((v) => v.id === id) : i; };
  return ofKind(kind).slice().sort((a, b) => rank(a.id) - rank(b.id)).map((v) => ({ ...v, on: !prefs.off.includes(v.id) }));
}

/** Can this venue be turned off? Not when it is the last one on of its kind. */
export function canTurnOff(prefs: VenuePrefs, id: string): boolean {
  const v = VENUES.find((x) => x.id === id);
  return !!v && venuesOf(prefs, v.kind).filter((x) => x.on).length > 1;
}

export function toggle(prefs: VenuePrefs, id: string): VenuePrefs {
  if (!known(id)) return prefs;
  if (prefs.off.includes(id)) return { ...prefs, off: prefs.off.filter((x) => x !== id) };
  return canTurnOff(prefs, id) ? { ...prefs, off: [...prefs.off, id] } : prefs;
}

/** Move a venue one place up (-1) or down (+1) among its kind. */
export function move(prefs: VenuePrefs, id: string, by: -1 | 1): VenuePrefs {
  const v = VENUES.find((x) => x.id === id);
  if (!v) return prefs;
  const ids = venuesOf(prefs, v.kind).map((x) => x.id);
  const i = ids.indexOf(id), j = i + by;
  if (j < 0 || j >= ids.length) return prefs;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  return { ...prefs, order: { ...prefs.order, [v.kind]: ids } };
}

/** The venue a kind's action goes to first: the first one that is on and, when a list is given, has the market. */
export function firstVenue(prefs: VenuePrefs, kind: VenueKind, has?: (id: string) => boolean): string | null {
  return venuesOf(prefs, kind).find((v) => v.on && (!has || has(v.id)))?.id ?? null;
}

/**
 * Where one market can be traded from this terminal, in the trader's order: the venues that are on and list it.
 * `why` is set when there is nowhere: every venue that lists it is off (the trader's doing, said so with the
 * names), or nothing we connect lists it.
 */
export function routes(prefs: VenuePrefs, kind: VenueKind, lists: (id: string) => boolean): { venues: VenueDef[]; why: string | null } {
  const listing = venuesOf(prefs, kind).filter((v) => lists(v.id));
  const venues = listing.filter((v) => v.on);
  if (venues.length) return { venues, why: null };
  if (!listing.length) return { venues, why: "No venue we connect lists this market." };
  const names = listing.map((v) => v.name);
  return { venues, why: (names.length === 1 ? names[0] + " is" : names.slice(0, -1).join(", ") + " and " + names[names.length - 1] + " are") + " turned off in Venues, and nowhere else lists this market." };
}
