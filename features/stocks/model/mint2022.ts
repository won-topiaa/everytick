/**
 * A Token-2022 mint read straight from its account bytes: what a tokenized stock says about itself on chain. Its
 * name and ticker (the TokenMetadata extension), its decimals and supply, whether its issuer has paused it, and its
 * UI multiplier (ScaledUiAmount): xStocks and Ondo carry splits and dividends as a multiplier on the displayed
 * amount, so one token is `multiplier` shares, not one (NVDAx: 1.0009 on 17 Nov 2026).
 *
 * Layout (spl-token-2022): the 82-byte base mint, padding to 165, the account type at 165 (1 = mint), then TLV
 * entries from 166: u16 type, u16 length, value. Types used here: 19 TokenMetadata, 25 ScaledUiAmount, 26 Pausable.
 */
export interface StockMint {
  mint: string;
  mintAuthority: string | null;
  decimals: number;
  supply: bigint;
  name: string;
  symbol: string;
  uri: string;
  /** shares per token as displayed; 1 when the mint has no ScaledUiAmount extension */
  multiplier: number;
  /** a new multiplier and when it takes effect (a split announced ahead), if any */
  nextMultiplier: { value: number; at: number } | null;
  paused: boolean;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  return "1".repeat(zeros) + out;
}

export function readStockMint(mint: string, data: Uint8Array): StockMint | null {
  if (data.length < 166 || data[165] !== 1) return null;   // not a Token-2022 mint with extensions
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const hasAuth = dv.getUint32(0, true) === 1;
  const out: StockMint = {
    mint, mintAuthority: hasAuth ? base58(data.subarray(4, 36)) : null,
    supply: dv.getBigUint64(36, true), decimals: data[44],
    name: "", symbol: "", uri: "", multiplier: 1, nextMultiplier: null, paused: false,
  };
  const dec = new TextDecoder();
  let at = 166;
  while (at + 4 <= data.length) {
    const type = dv.getUint16(at, true), len = dv.getUint16(at + 2, true);
    const v = at + 4;
    if (type === 0 || v + len > data.length) break;
    if (type === 19) {
      // update authority (32), mint (32), then name, symbol, uri as u32-length strings
      let p = v + 64;
      const str = () => { const n = dv.getUint32(p, true); const s = dec.decode(data.subarray(p + 4, p + 4 + n)); p += 4 + n; return s; };
      out.name = str().trim(); out.symbol = str().trim(); out.uri = str().trim();
    } else if (type === 25 && len >= 56) {
      // authority (32), multiplier f64, new multiplier effective timestamp i64, new multiplier f64
      const m = dv.getFloat64(v + 32, true), ts = Number(dv.getBigInt64(v + 40, true)), next = dv.getFloat64(v + 48, true);
      if (Number.isFinite(m) && m > 0) out.multiplier = m;
      if (ts > 0 && Number.isFinite(next) && next > 0 && next !== m) out.nextMultiplier = { value: next, at: ts * 1000 };
    } else if (type === 26 && len >= 33) {
      out.paused = data[v + 32] === 1;
    }
    at = v + len;
  }
  return out;
}

/** The issuers whose shares are listed, known by the mint authority their mints share (read from a mint of each, 17 Nov). */
export const ISSUERS = [
  { id: "xstocks", name: "xStocks", authority: "7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj", suffix: /x$/ , named: /\bxStock$/i },
  { id: "ondo", name: "Ondo", authority: "9foMHsSDq7nMg4WPusSz9eY7tyxyukqborA8GyU5cUxD", suffix: /on$/, named: /\(Ondo Tokenized\)$/i },
] as const;

/** the company or fund a share is of: "NVIDIA xStock" → NVIDIA, NVDAx → NVDA; null when the mint does not read as the issuer's */
export function underlyingOf(m: StockMint, issuer: (typeof ISSUERS)[number]): { ticker: string; company: string } | null {
  if (!issuer.named.test(m.name) || !issuer.suffix.test(m.symbol)) return null;
  const ticker = m.symbol.replace(issuer.suffix, "");
  const company = m.name.replace(issuer.named, "").trim();
  return ticker && company ? { ticker: ticker.toUpperCase(), company } : null;
}
