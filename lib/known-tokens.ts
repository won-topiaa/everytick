/**
 * Canonical Solana token metadata & crisp icon resolution shared across client, web, and worker.
 *
 * Ensures core collateral, major ecosystem tokens, and bridged assets always resolve instant
 * `/logos/...` vector/webp assets or verified upstream icons with zero cross-process cache misses.
 */

export interface KnownTokenMeta {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  /** Served directly from `/public/logos/...` in 0ms */
  localIcon?: string;
  /** Verified upstream logo URL cached by `features/spot/server/icons.ts` when no static `/public/logos` file exists */
  upstreamIcon?: string;
}

export const KNOWN_TOKENS: Readonly<Record<string, KnownTokenMeta>> = {
  So11111111111111111111111111111111111111112: {
    mint: "So11111111111111111111111111111111111111112",
    symbol: "SOL",
    name: "Solana",
    decimals: 9,
    localIcon: "/logos/sol.svg",
  },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: {
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    localIcon: "/logos/usdc.svg",
  },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: {
    mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    symbol: "USDT",
    name: "Tether USD",
    decimals: 6,
    localIcon: "/logos/usdt.svg",
  },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: {
    mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    symbol: "JUP",
    name: "Jupiter",
    decimals: 6,
    localIcon: "/logos/jup.svg",
  },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: {
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    symbol: "BONK",
    name: "Bonk",
    decimals: 5,
    upstreamIcon: "https://arweave.net/hQiPZOsRZXGXBJd_82PhVdlM_hACsT_q6wqwf5cSY7I",
  },
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: {
    mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    symbol: "WIF",
    name: "dogwifhat",
    decimals: 6,
    upstreamIcon: "https://bafkreibk3covs5ltyqxa272uodhculbr6kea6betidfwy3ajsav2vjzyum.ipfs.nftstorage.link",
  },
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: {
    mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
    symbol: "JTO",
    name: "Jito",
    decimals: 9,
    localIcon: "/logos/jto.svg",
  },
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: {
    mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3",
    symbol: "PYTH",
    name: "Pyth Network",
    decimals: 6,
    localIcon: "/logos/pyth.svg",
  },
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": {
    mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
    symbol: "RAY",
    name: "Raydium",
    decimals: 6,
    upstreamIcon: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R/logo.png",
  },
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: {
    mint: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE",
    symbol: "ORCA",
    name: "Orca",
    decimals: 6,
    upstreamIcon: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE/logo.png",
  },
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": {
    mint: "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4",
    symbol: "JLP",
    name: "Jupiter Perps LP",
    decimals: 6,
    upstreamIcon: "https://static.jup.ag/jlp/icon.png",
  },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: {
    mint: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
    symbol: "mSOL",
    name: "Marinade Staked SOL",
    decimals: 9,
    upstreamIcon: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So/logo.png",
  },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: {
    mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
    symbol: "JitoSOL",
    name: "Jito Staked SOL",
    decimals: 9,
    upstreamIcon: "https://storage.googleapis.com/token-metadata/JitoSOL-256.png",
  },
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: {
    mint: "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof",
    symbol: "RENDER",
    name: "Render",
    decimals: 8,
    localIcon: "/logos/render.svg",
  },
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": {
    mint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
    symbol: "WBTC",
    name: "Wrapped BTC",
    decimals: 8,
    localIcon: "/logos/btc.svg",
  },
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: {
    mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
    symbol: "cbBTC",
    name: "Coinbase Wrapped BTC",
    decimals: 8,
    localIcon: "/logos/btc.svg",
  },
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": {
    mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
    symbol: "WETH",
    name: "Wrapped Ether",
    decimals: 8,
    localIcon: "/logos/eth.svg",
  },
  "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN": {
    mint: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
    symbol: "TRUMP",
    name: "Official Trump",
    decimals: 6,
    localIcon: "/logos/trump.webp",
  },
  "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump": {
    mint: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump",
    symbol: "FARTCOIN",
    name: "Fartcoin",
    decimals: 6,
    localIcon: "/logos/fartcoin.svg",
  },
  pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn: {
    mint: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn",
    symbol: "PUMP",
    name: "Pump",
    decimals: 6,
    localIcon: "/logos/pump.webp",
  },
  "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv": {
    mint: "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv",
    symbol: "PENGU",
    name: "Pudgy Penguins",
    decimals: 6,
    upstreamIcon: "https://dd.dexscreener.com/ds-data/tokens/solana/2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv.png",
  },
};

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function knownTokenMeta(mint: string | null | undefined): KnownTokenMeta | null {
  if (!mint) return null;
  return Object.prototype.hasOwnProperty.call(KNOWN_TOKENS, mint) ? KNOWN_TOKENS[mint] : null;
}

/**
 * Resolves the crispest icon URL for any Solana mint on client or server:
 * 1. Local `/logos/...` vector/webp asset when bundled (0ms, offline-capable).
 * 2. Explicit `/logos/...` or `/api/tokens/icon/...` path if already formatted.
 * 3. Canonical `/api/tokens/icon/<mint>` proxy for any valid Solana mint.
 */
export function resolveTokenIconSrc(mint: string | null | undefined, rawIcon?: string | null): string | null {
  const known = knownTokenMeta(mint);
  if (known?.localIcon) return known.localIcon;
  if (rawIcon && (rawIcon.startsWith("/logos/") || rawIcon.startsWith("/api/tokens/icon/"))) return rawIcon;
  if (mint && MINT_RE.test(mint)) return "/api/tokens/icon/" + mint;
  return rawIcon || null;
}

/** Secondary CDN fallback URL if `/api/tokens/icon/<mint>` misses on a brand-new or uncached token. */
export function fallbackTokenIconSrc(mint: string | null | undefined): string | null {
  if (!mint || !MINT_RE.test(mint)) return null;
  const known = knownTokenMeta(mint);
  if (known?.localIcon) return known.localIcon;
  return "https://dd.dexscreener.com/ds-data/tokens/solana/" + mint + ".png";
}

export const POPULAR_SWAP_TOKENS: readonly { mint: string; symbol: string; name: string; decimals: number; icon: string }[] = [
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
  "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3",
].map((m) => {
  const k = KNOWN_TOKENS[m];
  return {
    mint: k.mint,
    symbol: k.symbol,
    name: k.name,
    decimals: k.decimals,
    icon: k.localIcon || "/api/tokens/icon/" + k.mint,
  };
});
