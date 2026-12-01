/**
 * Trading on the other Solana perp venues, in one shape.
 *
 * Only venues where the trader's own wallet signs every order on Solana are here: Phoenix (ours), Jupiter Perps
 * and GMX-Solana. Venues that hold a deposit and match somewhere else (Pacifica, Bulk, Flash Trade's rollup) are
 * left out on purpose.
 *
 * This file is the pure part (tested): the shared request/quote/position types, the price and unit arithmetic of
 * each venue, the layout of the GMX accounts we read ourselves, and the check that a transaction built by someone
 * else only touches the programs it should.
 */
export type TradeVenue = "phoenix" | "jupiter" | "gmx";
export type PayToken = "USDC" | "SOL";
export type Side = "long" | "short";

export interface TradeVenueInfo { id: TradeVenue; name: string; model: "order book" | "pool"; how: string }
export const TRADE_VENUES: TradeVenueInfo[] = [
  { id: "phoenix", name: "Phoenix", model: "order book", how: "On-chain order book. Orders fill against resting orders; one-click trading signs for you." },
  { id: "jupiter", name: "Jupiter Perps", model: "pool", how: "Trades against the JLP pool at the oracle price. No funding; an hourly borrow fee instead." },
  { id: "gmx", name: "GMX-Solana", model: "pool", how: "You sign an order; a keeper fills it at the oracle price a moment later. Unfilled orders return the collateral." },
];

export interface TradeMarket {
  venue: TradeVenue;
  /** the venue's own id for the market (a mint, a market token, a symbol) */
  id: string;
  /** the name we match across venues: BTC, SOL, NVDA */
  symbol: string;
  /** how the venue writes it */
  name: string;
  price: number | null;
  maxLeverage: number | null;
  minCollateralUsd: number;
  pay: PayToken[];
  note?: string;
  /** a mint whose spot candles chart this market when our own book does not list it */
  chartMint?: string | null;
  /** yearly funding a long pays (fraction) and open interest, where the venue has them */
  fundingYear?: number | null; oiUsd?: number | null;
  /** remaining executable pool capacity per side in USD, where reported by the venue */
  longAvailableUsd?: number | null; shortAvailableUsd?: number | null;
  /** a pool's yearly borrow fee per side, where it charges one instead of funding (Jupiter) */
  borrowYear?: { long: number; short: number } | null;
}
/** A market on a venue, as a tab and a link remember it: "gmx:XAU". */
export const venueKey = (venue: TradeVenue, symbol: string) => venue + ":" + symbol;
export function parseVenueKey(key: string | null | undefined): { venue: TradeVenue; symbol: string } | null {
  const m = /^(phoenix|jupiter|gmx):([A-Za-z0-9._-]{1,24})$/.exec(key || "");
  return m ? { venue: m[1] as TradeVenue, symbol: m[2] } : null;
}

export interface OpenRequest {
  venue: TradeVenue; market: string; side: Side; pay: PayToken;
  /** amount of the pay token, in whole units (1.5 SOL, 25 USDC) */
  amount: number; leverage: number; slippageBps: number; wallet: string;
  /** optional order type ("market" default, "limit" supported natively on GMX-Solana) */
  orderType?: "market" | "limit";
  /** target trigger/limit price in USD when orderType === "limit" */
  limitPrice?: number;
}
export interface CloseRequest { venue: TradeVenue; position: string; wallet: string; slippageBps: number; receive?: PayToken }

export interface VenueOrder {
  venue: TradeVenue;
  id: string;
  market: string;
  symbol: string;
  side: Side;
  kind: "limit" | "stop";
  sizeUsd: number;
  collateralUsd: number | null;
  collateralToken: string | null;
  triggerPrice: number;
  mark: number | null;
}

export interface TradeQuote {
  venue: TradeVenue; market: string; symbol: string; side: Side;
  /** the price the venue would use now */
  price: number | null;
  /** the worst price the order accepts */
  worst: number | null;
  sizeUsd: number; collateralUsd: number; leverage: number; liq: number | null;
  fees: { label: string; usd: number | null; text?: string }[];
  notes: string[];
}
export interface Built {
  quote: TradeQuote;
  /** base64, unsigned (or partly signed by the venue): the wallet adds its signature */
  tx: string;
  /** "send": we broadcast it. "venue": the venue's keeper co-signs, so it goes back through the venue. */
  submit: "send" | "venue";
  /** passed back unchanged when submit is "venue" */
  action?: string;
}
export interface VenuePosition {
  venue: TradeVenue; id: string; market: string; symbol: string; side: Side;
  sizeUsd: number; collateralUsd: number | null; collateralToken: string | null;
  entry: number | null; mark: number | null; liq: number | null; pnlUsd: number | null; leverage: number | null;
  /** Net annualized carry rate fraction (positive = trader receives, negative = trader pays) */
  carryYear?: number | null;
  /** Present for 1-TX low-leverage spot-backed positions across Kamino / Jupiter Lend / Save / 0.xyz so UI closes them atomically via /api/swap/txm */
  atomic?: {
    protocol?: "kamino" | "juplend" | "save" | "p0";
    collReserveId: string;
    debtReserveId: string;
    vaultId?: number;
    positionId?: number;
    accountAddress?: string;
  } | null;
}

export const isAddress = (s: unknown): s is string => typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/** Bounds a request before any venue sees it. Returns the reason it is refused, or null. */
export function refuseOpen(r: Partial<OpenRequest>, m: Pick<TradeMarket, "maxLeverage" | "minCollateralUsd" | "pay"> | null, payUsd: number | null): string | null {
  if (!isAddress(r.wallet)) return "Connect a wallet first.";
  if (r.side !== "long" && r.side !== "short") return "Choose long or short.";
  if (!m) return "This market is not available on that venue.";
  if (!r.pay || !m.pay.includes(r.pay)) return "This market takes " + m.pay.join(" or ") + " as collateral.";
  if (!(Number(r.amount) > 0) || !Number.isFinite(Number(r.amount))) return "Enter an amount.";
  if (!(Number(r.leverage) >= 1)) return "Leverage starts at 1×.";
  if (m.maxLeverage && Number(r.leverage) > m.maxLeverage) return "This market allows up to " + trimLev(m.maxLeverage) + "× here.";
  if (!(Number(r.slippageBps) >= 1 && Number(r.slippageBps) <= 1000)) return "Slippage must be between 0.01% and 10%.";
  if (r.orderType === "limit" && (!(Number(r.limitPrice) > 0) || !Number.isFinite(Number(r.limitPrice)))) return "Enter a limit price.";
  if (payUsd != null && payUsd + 1e-9 < m.minCollateralUsd) {
    const minTxt = m.minCollateralUsd < 1 ? m.minCollateralUsd.toFixed(2) : String(m.minCollateralUsd);
    return "The smallest position here needs $" + minTxt + " of collateral.";
  }
  return null;
}
export const trimLev = (v: number) => (v >= 10 ? String(Math.floor(v)) : String(Math.floor(v * 10) / 10));

/**
 * The worst price an order may fill at. Buying (opening a long, closing a short) accepts a higher price;
 * selling (opening a short, closing a long) accepts a lower one.
 */
export function worstPrice(price: number, side: Side, slippageBps: number, opening: boolean): number {
  const buying = (side === "long") === opening;
  return price * (1 + (buying ? 1 : -1) * slippageBps / 10_000);
}

/** Where a position is liquidated, ignoring fees that accrue later: collateral gone except the maintenance part. */
export function roughLiq(entry: number, side: Side, leverage: number, maintenance = 0.01): number | null {
  if (!(entry > 0) || !(leverage > 1)) return null;
  const move = 1 / leverage - maintenance;
  if (move <= 0) return null;
  return side === "long" ? entry * (1 - move) : entry * (1 + move);
}

// ── GMX-Solana ──────────────────────────────────────────────────────────────────────────────────────────────
/** GMX keeps dollars with 20 decimals. */
export const GMX_USD = 10n ** 20n;
export const gmxUsd = (usd: number): bigint => BigInt(Math.round(usd * 1e6)) * 10n ** 14n;
export const fromGmxUsd = (v: bigint): number => Number(v / 10n ** 12n) / 1e8;
/** A "unit price" is dollars (20 decimals) per smallest unit of the token. */
export function gmxUnitPrice(usd: number, decimals: number): bigint {
  // twelve significant digits of the price survive, whatever its size
  const scaled = BigInt(Math.round(usd * 1e12));
  const exp = 20 - decimals - 12;
  return exp >= 0 ? scaled * 10n ** BigInt(exp) : scaled / 10n ** BigInt(-exp);
}
export function fromGmxUnitPrice(v: bigint, decimals: number): number {
  const exp = 20 - decimals - 12;
  const scaled = exp >= 0 ? v / 10n ** BigInt(exp) : v * 10n ** BigInt(-exp);
  return Number(scaled) / 1e12;
}
/** "SOL/USD[WSOL-USDC]" → the index and the two pool tokens. FX pairs quoted the other way keep their name. */
export function parseGmxName(name: string): { symbol: string; long: string; short: string } | null {
  const m = /^([A-Z0-9]+)\/([A-Z0-9]+)\[([A-Za-z0-9]+)-([A-Za-z0-9]+)\]$/.exec(name.trim());
  if (!m) return null;
  const [, base, quote, long, short] = m;
  return { symbol: quote === "USD" ? base : base + quote, long, short };
}
export interface GmxPool { name: string; marketToken: string; long: string; short: string; index: string; address: string; supply: bigint }
/**
 * One pool per symbol: the deepest one whose short token is USDC, so every market can be opened with USDC
 * (and with SOL where the long token is wrapped SOL).
 */
export function pickGmxPools(pools: GmxPool[], usdc: string): Map<string, GmxPool> {
  const out = new Map<string, GmxPool>();
  for (const p of pools) {
    const n = parseGmxName(p.name);
    if (!n || p.short !== usdc) continue;
    const had = out.get(n.symbol);
    if (!had || p.supply > had.supply) out.set(n.symbol, p);
  }
  return out;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  return "1".repeat(zeros) + s;
}
const u128 = (b: Uint8Array, o: number): bigint => { let v = 0n; for (let i = 15; i >= 0; i--) v = (v << 8n) | BigInt(b[o + i]); return v; };
const text = (b: Uint8Array) => { let s = ""; for (const c of b) { if (c === 0) break; s += String.fromCharCode(c); } return s; };

export interface GmxToken { name: string; decimals: number; precision: number; synthetic: boolean; /** hex; all zeros when the token has no Pyth feed */ pyth: string }
/**
 * The store's token map: an 8-byte tag, a header (version, store, 256 slots of token → index, a count) and then
 * one 328-byte config per token (name, flags, decimals, precision, provider, four feeds of 64 bytes).
 */
export function decodeGmxTokenMap(data: Uint8Array): Map<string, GmxToken> {
  const SLOTS = 48, SLOT = 33, N = 256, CONFIGS = 8 + 8556, CONFIG = 328;
  const out = new Map<string, GmxToken>();
  if (data.length < CONFIGS) return out;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = Math.min(N, view.getUint32(SLOTS + N * SLOT, true));
  for (let i = 0; i < count; i++) {
    const o = SLOTS + i * SLOT, at = CONFIGS + data[o + 32] * CONFIG;
    if (at + CONFIG > data.length) continue;
    const c = data.subarray(at, at + CONFIG);
    let pyth = "";
    for (const x of c.subarray(36 + 64, 36 + 64 + 32)) pyth += x.toString(16).padStart(2, "0");
    out.set(base58(data.subarray(o, o + 32)), { name: text(c.subarray(0, 32)), synthetic: (c[32] & 4) !== 0, decimals: c[33], precision: c[34], pyth });
  }
  return out;
}
/** Market account: the name sits 24 bytes in, 64 bytes long. */
export const gmxMarketName = (data: Uint8Array) => text(data.subarray(24, 24 + 64));
/** Position account, the fields the SDK does not hand out. */
export function readGmxPosition(data: Uint8Array): { side: Side; owner: string; marketToken: string; collateralToken: string; sizeUsd: bigint } | null {
  if (data.length < 232) return null;
  const kind = data[42];
  if (kind !== 1 && kind !== 2) return null;
  return { side: kind === 1 ? "long" : "short", owner: base58(data.subarray(56, 88)), marketToken: base58(data.subarray(88, 120)), collateralToken: base58(data.subarray(120, 152)), sizeUsd: u128(data, 152 + 64) };
}
/** Offsets used as account filters. */
export const GMX_POSITION_OWNER_OFFSET = 56;
export const GMX_ORDER_OWNER_OFFSET = 88;
const SYS_PROGRAM_ID = "11111111111111111111111111111111";
const optPubkey = (b: Uint8Array, o: number): string | undefined => {
  const s = base58(b.subarray(o, o + 32));
  return s === SYS_PROGRAM_ID ? undefined : s;
};
/** Decodes a resting GMX Order account (2472 bytes) for open-order display and 1-click cancellation. */
export function readGmxOrder(data: Uint8Array): {
  owner: string;
  receiver: string;
  rentReceiver: string;
  marketToken: string;
  initialCollateralToken: string | undefined;
  finalOutputToken: string | undefined;
  longToken: string | undefined;
  shortToken: string | undefined;
  collateralToken: string | null;
  shouldUnwrapNativeToken: boolean;
  side: Side;
  kind: "limit" | "stop";
  actionKind: number;
  sizeUsd: bigint;
  triggerPrice: bigint;
  acceptablePrice: bigint;
} | null {
  if (data.length < 2248) return null;
  const actionKind = data[2104];
  const sideByte = data[2105];
  if (sideByte !== 0 && sideByte !== 1) return null;
  const sizeUsd = u128(data, 2184);
  const triggerPrice = u128(data, 2216);
  const acceptablePrice = u128(data, 2232);
  // Market orders have triggerPrice === 0n and are filled in seconds by keepers; only resting trigger orders have triggerPrice > 0n
  if (sizeUsd === 0n || triggerPrice === 0n) return null;
  const owner = base58(data.subarray(88, 120));
  const initialCollateralToken = optPubkey(data, 560);
  const finalOutputToken = optPubkey(data, 624);
  return {
    owner,
    receiver: optPubkey(data, 176) ?? owner,
    rentReceiver: optPubkey(data, 208) ?? owner,
    marketToken: base58(data.subarray(528, 560)),
    initialCollateralToken,
    finalOutputToken,
    longToken: optPubkey(data, 688),
    shortToken: optPubkey(data, 752),
    collateralToken: optPubkey(data, 2112) ?? initialCollateralToken ?? finalOutputToken ?? null,
    shouldUnwrapNativeToken: data[2106] !== 0,
    side: sideByte === 0 ? "long" : "short",
    // GMX OrderKind: 5 = LimitSwap, 6 = LimitIncrease, 7 = LimitDecrease, 8 = StopLossDecrease
    kind: actionKind === 8 ? "stop" : "limit",
    actionKind,
    sizeUsd,
    triggerPrice,
    acceptablePrice,
  };
}
/** The fee factor a builder advertises on its own user account (20 decimals; 1e16 = 0.01%). */
export const readGmxBuilderFactor = (data: Uint8Array): bigint => (data.length >= 8 + 384 + 16 ? u128(data, 8 + 384) : 0n);

// ── A transaction somebody else built ──────────────────────────────────────────────────────────────────────
const COMMON = ["11111111111111111111111111111111", "ComputeBudget111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"];
export const VENUE_PROGRAMS: Record<Exclude<TradeVenue, "phoenix">, string[]> = {
  // Jupiter Perps, its swap program, its price oracle (Doves) and the chain's own signature check the oracle price is verified with
  jupiter: ["PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu", "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", "DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e", "Ed25519SigVerify111111111111111111111111111"],
  gmx: ["Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo"],
};
/**
 * A transaction a venue's API built for a trader is only passed on when the trader pays for it, no other wallet
 * of ours has to sign, and every instruction goes to that venue's program or a standard one.
 */
export function refuseBuiltTx(venue: Exclude<TradeVenue, "phoenix">, wallet: string, feePayer: string, programs: string[], extra: string[] = []): string | null {
  if (feePayer !== wallet) return "The transaction is not paid by this wallet.";
  if (!programs.length) return "The transaction is empty.";
  const ok = new Set([...COMMON, ...VENUE_PROGRAMS[venue], ...extra]);
  const odd = programs.find((p) => !ok.has(p));
  return odd ? "The transaction calls a program we do not expect (" + odd.slice(0, 8) + "…)." : null;
}

// ── GMX-Solana builder fee ──────────────────────────────────────────────────────────────────────────────────
// A builder (us) advertises a fee factor on its GMX user account; each order we build checkpoints that factor
// (set_builder_fee, signed by the trader with the order, refused by GMX if the factor changed since); the fee is
// charged on the position size at execution and settles into the builder's claim vault, the associated token
// account of the builder's user account for the order's output token. Checked by simulation on mainnet,
// 2026-11-17: setup, an order carrying 0.02%, and an order expecting another rate refused (BuilderFeeFactorMismatched).
// The store's cap was between 0.2% and 0.5% that day (it was 0 on 11 Nov).
export const GMX_FACTOR_UNIT = 10n ** 20n;
/** Basis points → a GMX factor (20 decimals): 1 bp = 1e16. */
export const gmxFactorOfBps = (bps: number): bigint => BigInt(Math.round(bps * 100)) * 10n ** 14n;
/** A GMX factor → basis points. */
export const bpsOfGmxFactor = (f: bigint): number => Number(f / 10n ** 12n) / 1e4;
/** prepare_user: Anchor discriminator of `global:prepare_user` (accounts: owner w+s, store, user w, system program). */
export const GMX_PREPARE_USER = "bead8fc18b50e785";
