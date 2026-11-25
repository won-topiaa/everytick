/**
 * Who holds a token: the largest holders, what each one is, and how concentrated the supply is.
 *
 * The list comes from Jupiter's data host (the hundred largest holders, with its labels for pools, exchanges,
 * locks and known wallets); the supply, the deployer and the launch roles come from what we already know about
 * the token. This file only shapes that into what the panel shows, so it can be tested without a network.
 *
 * Rules it keeps:
 *  - a pool, an exchange or a lock is not one holder's wallet: each is named for what it is, and none of them
 *    counts toward "the ten largest wallets";
 *  - a share is only shown against a supply that fits the amounts — when the holders listed add up to more than
 *    the supply, the two are in different units and no share is shown at all;
 *  - names come from the source's own labels, never from a name a wallet gave itself.
 */
import { lockLine, type LockView } from "./locks.ts";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const isMint = (v: string) => ADDRESS.test(v);

export type HolderKind = "wallet" | "pool" | "exchange" | "locked" | "named" | "maker";

export interface Holder {
  address: string;
  /** tokens held, in displayed units */
  amount: number;
  /** part of the total supply, 0..1; null when the supply is not known */
  share: number | null;
  usd: number | null;
  kind: HolderKind;
  /** what is known about it, in a few words; null for a wallet nothing is known about */
  label: string | null;
  /** a lock whose account we could read: when it unlocks and who can cancel it (features/asset/model/locks.ts) */
  lock?: LockView;
  /** who paid for this wallet's first SOL, as the holder source knows it; only on long lists (our bubble map) */
  funder?: string;
}
export interface HolderGroup { count: number; share: number | null }
export interface HolderBook {
  mint: string;
  /** addresses holding the token, as the source counts them */
  count: number | null;
  supply: number | null;
  /** largest first, every kind, at most MAX_ROWS */
  top: Holder[];
  /** how many of the largest holders the figures below were worked out from (the source lists a hundred) */
  listed: number;
  /** the ten largest wallets together, 0..1 — fewer when fewer than ten of those listed are wallets (`wallets`) */
  top10: number | null;
  wallets: number;
  pools: HolderGroup;
  exchanges: HolderGroup;
  locked: HolderGroup;
  /**
   * What the locks among the listed holders come to, for those whose accounts we could read: the soonest unlock
   * (when, and the part of the supply it frees), and how many can be cancelled by someone. Null when none was read.
   */
  locks: { read: number; next: { at: number; share: number | null } | null; cancellable: number } | null;
  /** the largest set of unlabelled wallets, among those listed, whose first SOL came from one address (3 or more) */
  funded: { by: string; wallets: number; share: number | null } | null;
  at: number;
}

/** what we know about the token from elsewhere */
export interface HolderContext {
  supply: number | null;
  price: number | null;
  /** the address that created the token */
  dev: string | null;
  /** launch roles found by our own analysis, by address (features/scout/model/intel.ts) */
  roles?: ReadonlyMap<string, string>;
  /** locks read from the chain, by the holder's address (features/asset/model/locks.ts) */
  locks?: ReadonlyMap<string, LockView>;
}

export const MAX_ROWS = 8;
const FUNDED_MIN = 3;
/** the hundred largest can hold all of the supply but not more; a little over is rounding and timing */
const OVER_SUPPLY = 1.02;

interface RawHolder {
  address?: unknown; amount?: unknown;
  tags?: unknown; holderTags?: unknown; walletCategories?: unknown;
  addressInfo?: { fundingAddress?: unknown } | null;
}

const KIND: Record<string, HolderKind> = { pool: "pool", "bonding curve": "pool", cex: "exchange", lock: "locked", mm: "maker" };
const pos = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
/** a label is a few printable words: anything else in the field is not shown */
const words = (v: unknown) => (typeof v === "string" ? v.replace(/[^\x20-\x7E]/g, "").replace(/\s+/g, " ").trim().slice(0, 40) : "");

/** "BINANCE" → "Binance", "CRYPTO.COM" → "Crypto.com"; short all-capitals names (OKX) are left as they are. */
function exchangeName(name: string) {
  return name.length > 3 && name === name.toUpperCase() ? name[0] + name.slice(1).toLowerCase() : name;
}
function tagLabel(kind: HolderKind, name: string): string {
  if (kind === "pool") return name.replace(/\s+liquidity pool$/i, " pool").replace(/\s+bonding curve$/i, " bonding curve") || "Pool";
  if (kind === "exchange") return exchangeName(name) || "Exchange";
  if (kind === "locked") return name || "Lock";
  return name;
}

/** `rows`: how many of the largest to list in `top`; past MAX_ROWS (our bubble map) each also carries its funder. */
export function shapeHolders(mint: string, raw: unknown, ctx: HolderContext, at = Date.now(), rowsWanted = MAX_ROWS): HolderBook {
  const body = (raw && typeof raw === "object" ? raw : {}) as { holders?: unknown; count?: unknown };
  const rows: (Omit<Holder, "share" | "usd"> & { funder: string })[] = [];
  const seen = new Set<string>();
  for (const r of Array.isArray(body.holders) ? (body.holders as RawHolder[]) : []) {
    const address = typeof r?.address === "string" ? r.address : "";
    const amount = pos(r?.amount);
    if (!isMint(address) || amount == null || seen.has(address)) continue;
    seen.add(address);
    const tag = (Array.isArray(r.tags) ? r.tags : []).find((t): t is { id?: unknown; name?: unknown } => !!t && typeof t === "object");
    const tagId = words(tag?.id).toLowerCase(), tagName = words(tag?.name);
    // an entry of KIND only: a tag called "constructor" is not a kind
    const kind: HolderKind = tag ? (Object.hasOwn(KIND, tagId) ? KIND[tagId] : "named") : "wallet";
    const first = (v: unknown) => words(Array.isArray(v) ? v[0] : "");
    // The deployer and our own launch findings come first: they are about this token. Then the source's label for
    // the address, then its looser marks.
    const own = address === ctx.dev ? "deployer" : ctx.roles?.get(address) || "";
    const theirs = tag ? tagLabel(kind, tagName) : first(r.holderTags) || first(r.walletCategories);
    const label = own && theirs && kind !== "wallet" ? own + ", " + theirs : own || theirs || null;
    const funder = typeof r.addressInfo?.fundingAddress === "string" && isMint(r.addressInfo.fundingAddress) ? r.addressInfo.fundingAddress : "";
    rows.push({ address, amount, kind, label, funder });
  }
  rows.sort((a, b) => b.amount - a.amount);

  const total = rows.reduce((s, r) => s + r.amount, 0);
  const supply = ctx.supply != null && ctx.supply > 0 && total <= ctx.supply * OVER_SUPPLY ? ctx.supply : null;
  const share = (amount: number) => (supply ? Math.min(1, amount / supply) : null);
  const price = pos(ctx.price);
  const group = (kind: HolderKind): HolderGroup => {
    const of = rows.filter((r) => r.kind === kind);
    return { count: of.length, share: share(of.reduce((s, r) => s + r.amount, 0)) };
  };
  const wallets = rows.filter((r) => r.kind === "wallet" || r.kind === "named" || r.kind === "maker");

  // wallets first funded by one address: a fact about the addresses, not a verdict (an exchange's withdrawal
  // wallet funds thousands of unrelated people)
  const byFunder = new Map<string, { wallets: number; amount: number }>();
  for (const r of rows) {
    if (r.kind !== "wallet" || !r.funder) continue;
    const g = byFunder.get(r.funder) || { wallets: 0, amount: 0 };
    g.wallets += 1; g.amount += r.amount;
    byFunder.set(r.funder, g);
  }
  let funded: HolderBook["funded"] = null;
  for (const [by, g] of byFunder) {
    if (g.wallets < FUNDED_MIN) continue;
    if (!funded || g.wallets > funded.wallets) funded = { by, wallets: g.wallets, share: share(g.amount) };
  }

  // the locks we could read: the soonest unlock among them and how many someone can undo
  let locks: HolderBook["locks"] = null;
  for (const r of rows) {
    const v = r.kind === "locked" ? ctx.locks?.get(r.address) : undefined;
    if (!v || v.cancelled) continue;
    locks ??= { read: 0, next: null, cancellable: 0 };
    locks.read += 1;
    if (v.cancel !== "nobody") locks.cancellable += 1;
    if (v.nextAt != null && (!locks.next || v.nextAt < locks.next.at)) locks.next = { at: v.nextAt, share: v.nextPart != null ? share(r.amount * v.nextPart) : null };
  }

  const count = pos(body.count);
  return {
    mint, at, supply, funded, locks,
    count: count != null ? Math.max(Math.round(count), rows.length) : rows.length ? null : 0,
    listed: rows.length,
    top: rows.slice(0, rowsWanted).map((r) => {
      const lock = r.kind === "locked" ? ctx.locks?.get(r.address) : undefined;
      return { address: r.address, amount: r.amount, kind: r.kind, label: r.label, share: share(r.amount), usd: price ? r.amount * price : null, ...(lock ? { lock } : {}), ...(rowsWanted > MAX_ROWS && r.funder ? { funder: r.funder } : {}) };
    }),
    top10: supply && wallets.length ? share(wallets.slice(0, 10).reduce((s, r) => s + r.amount, 0)) : null,
    wallets: Math.min(10, wallets.length),
    pools: group("pool"), exchanges: group("exchange"), locked: group("locked"),
  };
}

/** A share of the supply as text: one decimal, and never "0.0%" for something that is held. */
export function sharePct(share: number | null): string {
  if (share == null) return "—";
  if (share <= 0) return "0%";
  if (share < 0.0005) return "<0.1%";
  return (share >= 0.9995 ? "100" : (share * 100).toFixed(1)) + "%";
}

/** One line for the top of the panel: how many hold it and how concentrated it is. */
export function holderSummary(b: HolderBook): string {
  if (!b.listed) return "No holder list for this token yet.";
  const who = b.count != null ? b.count.toLocaleString("en-US") + (b.count === 1 ? " holder. " : " holders. ") : "";
  if (b.supply == null) return who + "Its supply is not known right now, so shares of it are not shown.";
  if (b.top10 == null) return who + "None of the largest holders is a wallet: they are pools, exchanges and locks.";
  let s = who + (b.wallets >= 10 ? "The ten largest wallets hold " : b.wallets === 1 ? "The one wallet among the largest holders holds " : "The " + b.wallets + " wallets among the largest holders hold ") + sharePct(b.top10) + " of the supply";
  const aside: [string, number][] = [];
  if (b.pools.count && b.pools.share) aside.push(["pools", b.pools.share]);
  if (b.exchanges.count && b.exchanges.share) aside.push(["exchanges", b.exchanges.share]);
  if (b.locked.count && b.locked.share) aside.push(["locks", b.locked.share]);
  aside.forEach(([name, part], i) => { s += (i ? ", " + name + " " : "; " + name + " hold another ") + sharePct(part); });
  return s + ".";
}

/**
 * The connected wallet's own holding, put beside the list: its share and worth in the same terms as the rows above
 * it (worked out from a listed row's own share and worth per token, so a token shown in scaled units stays
 * consistent). `listed` when the wallet is already one of the rows; null when it holds none.
 */
export function ownHolding(book: HolderBook, address: string, amount: number): { listed: boolean; amount: number; share: number | null; usd: number | null } | null {
  const row = book.top.find((h) => h.address === address);
  if (row) return { listed: true, amount: row.amount, share: row.share, usd: row.usd };
  if (!(amount > 0) || !Number.isFinite(amount)) return null;
  const withShare = book.top.find((h) => h.amount > 0 && h.share != null && h.share > 0);
  const withUsd = book.top.find((h) => h.amount > 0 && h.usd != null && h.usd > 0);
  return {
    listed: false, amount,
    share: withShare ? amount * ((withShare.share as number) / withShare.amount) : null,
    usd: withUsd ? amount * ((withUsd.usd as number) / withUsd.amount) : null,
  };
}

/** The addresses a holder list marks as locks, largest first: the accounts worth reading for a schedule. */
export function lockAddresses(raw: unknown, max = 20): string[] {
  const list = raw && typeof raw === "object" && Array.isArray((raw as { holders?: unknown }).holders) ? ((raw as { holders: RawHolder[] }).holders) : [];
  const out: string[] = [];
  for (const r of list) {
    const tag = (Array.isArray(r?.tags) ? r.tags : []).find((t): t is { id?: unknown } => !!t && typeof t === "object");
    if (typeof r?.address === "string" && isMint(r.address) && words(tag?.id).toLowerCase() === "lock" && !out.includes(r.address)) out.push(r.address);
    if (out.length >= max) break;
  }
  return out;
}

/** One sentence about the locks, or null when none could be read: the soonest unlock and who can undo how many. */
export function lockSummary(b: HolderBook, day: (ms: number) => string): string | null {
  const l = b.locks;
  if (!l) return null;
  const n = l.read === 1 ? "The one lock read" : "Of the " + l.read + " locks read,";
  const next = l.next ? (l.read === 1 ? " unlocks next on " : " the next unlock is on ") + day(l.next.at) + (l.next.share != null ? ", freeing " + sharePct(l.next.share) + " of the supply" : "") : l.read === 1 ? " has fully unlocked" : " all have fully unlocked";
  const undo = l.cancellable === 0 ? " None can be cancelled." : l.cancellable === l.read ? (l.read === 1 ? " It can be cancelled by its creator or recipient, which ends the lock." : " All of them can be cancelled by their creator or recipient, which ends the lock.") : " " + l.cancellable + " of them can be cancelled by their creator or recipient, which ends the lock.";
  return n + next + "." + undo;
}
export { lockLine };
