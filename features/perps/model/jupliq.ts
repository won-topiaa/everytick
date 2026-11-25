/**
 * Jupiter Perps positions read from the chain, and where each is liquidated.
 *
 * Every position is an account of Jupiter's perpetuals program: its owner, the market's custody, the custody its
 * collateral sits in, its side, entry price, size and collateral in dollars (six decimals), and the custody's
 * cumulative borrow rate when it was last changed. The borrow owed since is the custody's cumulative rate now less
 * that snapshot, times the size (rates carry nine decimals). Jupiter's own rule for the liquidation price
 * (its developer docs, "Calculating liquidation price"): the most a position may lose is size ÷ max leverage plus
 * the closing fee plus the borrow owed; the price moves from entry by |that − collateral| ÷ size.
 *
 * Checked 18 Nov 2026 against the prices Jupiter's own API reports for fifteen open positions (1.7× to 155×, both
 * sides, three markets): within 0.02% for fourteen, 0.24% for the one at 1.7×. Offsets were read from live
 * accounts (a position is 216 bytes; a custody's cumulative rate sits before the timestamp of its last update).
 * Pure.
 */
export const JUP_PERPS_PROGRAM = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
/** sha256("account:Position")[0..8], base58: the filter that lists positions and nothing else */
export const JUP_POSITION_DISC = "VZMoMoKgZQb";
export const JUP_SIDE_OFFSET = 152, JUP_SIZE_OFFSET = 161;
/** the market a custody is: Jupiter Perps trades three */
export const JUP_CUSTODY_SYMBOL: Record<string, string> = {
  "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz": "SOL",
  "5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm": "BTC",
  AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn: "ETH",
};
const MAX_LEVERAGE = 500, CLOSE_FEE = 0.0006, RATE_POWER = 1e9, USD = 1e6;

export interface JupPosition {
  /** raw 32-byte keys; the caller names them (base58) */
  owner: Uint8Array; custody: Uint8Array; collateralCustody: Uint8Array;
  openTime: number; updateTime: number; side: "long" | "short" | null;
  price: number; sizeUsd: number; collateralUsd: number; interestSnapshot: bigint;
}
const u64 = (d: Uint8Array, o: number) => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(d[o + i]); return v; };
const u128 = (d: Uint8Array, o: number) => (u64(d, o + 8) << 64n) | u64(d, o);

/** a position account as the program lays it out; null for anything shorter */
export function readJupPosition(d: Uint8Array): JupPosition | null {
  if (d.length < 209) return null;
  const side = d[JUP_SIDE_OFFSET];
  return {
    owner: d.subarray(8, 40), custody: d.subarray(72, 104), collateralCustody: d.subarray(104, 136),
    openTime: Number(u64(d, 136)), updateTime: Number(u64(d, 144)), side: side === 1 ? "long" : side === 2 ? "short" : null,
    price: Number(u64(d, 153)) / USD, sizeUsd: Number(u64(d, JUP_SIZE_OFFSET)) / USD, collateralUsd: Number(u64(d, 169)) / USD, interestSnapshot: u128(d, 185),
  };
}
/** a custody's cumulative borrow rate (nine decimals) */
export function readCumulativeRate(d: Uint8Array): bigint | null { return d.length >= 286 ? u128(d, 262) : null; }

/**
 * Where a position is liquidated and the borrow it owes. `cumulative`: its collateral custody's cumulative rate now;
 * without it the borrow is taken as nothing (the price is then a little too far from the mark for a long-held one).
 */
export function jupLiquidation(p: Pick<JupPosition, "side" | "price" | "sizeUsd" | "collateralUsd" | "interestSnapshot">, cumulative: bigint | null): { liq: number | null; borrowUsd: number } {
  if (!p.side || !(p.sizeUsd > 0) || !(p.price > 0)) return { liq: null, borrowUsd: 0 };
  const owed = cumulative != null && cumulative > p.interestSnapshot ? Number(cumulative - p.interestSnapshot) : 0;
  const borrowUsd = (owed * p.sizeUsd) / RATE_POWER;
  const maxLoss = p.sizeUsd / MAX_LEVERAGE + p.sizeUsd * CLOSE_FEE + borrowUsd;
  const move = (Math.abs(maxLoss - p.collateralUsd) * p.price) / p.sizeUsd;
  const under = maxLoss > p.collateralUsd;   // already past its margin: the price is on the wrong side of entry
  const liq = p.side === "long" ? (under ? p.price + move : p.price - move) : under ? p.price - move : p.price + move;
  return { liq: Number.isFinite(liq) && liq > 0 ? liq : null, borrowUsd };
}

/**
 * A node's answer to getProgramAccounts for a large program is hundreds of megabytes of JSON; it is read as it
 * arrives and never held whole. Each account is one object with a "pubkey" and a "data": ["<base64>", "base64"],
 * in either order; a pair is given out as soon as both have been seen.
 */
export class AccountStream {
  private rest = "";
  private key: string | null = null;
  private data: string | null = null;
  push(chunk: string): { pubkey: string; data: string }[] {
    const text = this.rest + chunk, out: { pubkey: string; data: string }[] = [];
    const re = /"pubkey":"([1-9A-HJ-NP-Za-km-z]{32,44})"|"data":\["([A-Za-z0-9+/=]*)","base64"\]/g;
    let m: RegExpExecArray | null, end = 0;
    while ((m = re.exec(text))) {
      if (m[1] != null) this.key = m[1]; else this.data = m[2];
      if (this.key != null && this.data != null) { out.push({ pubkey: this.key, data: this.data }); this.key = null; this.data = null; }
      end = re.lastIndex;
    }
    // what is left may hold the start of the next token: the tail is kept, bounded (a token is far shorter than this)
    this.rest = text.slice(Math.max(end, text.length - 512));
    return out;
  }
}
