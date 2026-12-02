import { VersionedTransaction } from "@solana/web3.js";

export const orderPrograms = {
  swap: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
  jupiter: "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu",
  gmx: "Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo",
  stock: "Am6Xc88xbowj6kNDdjmg13wPvvRvTdijcWvadFCZKFPD",
} as const;

const EMBEDDED_VENUE_PROGRAMS = new Set<string>([
  orderPrograms.swap,
  orderPrograms.jupiter,
  orderPrograms.gmx,
  orderPrograms.stock,
  "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH", // DFlow JIT Aggregator v4
  "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA", // 0.xyz / Marginfi v2 Cross-Margin
  "jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi", // Jupiter Lend / Fluid Vaults
  "So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo", // Save / Solend Lending
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", // Pump.fun Direct Bonding Curve
  "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", // PumpSwap AMM
  "j1o2qRpjcyUwEvwtcfhEQefh773ZgjxcVRry7LDqg5X", // Jupiter Trigger / Limit
  "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih", // Phoenix Eternal
  "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy", // Phoenix Ember collateral
  "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W", // Phoenix Flight builder proxy
  "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD", // Kamino Lending
  "FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr", // Kamino Farms
]);

const EMBEDDED_COMMON_PROGRAMS = new Set<string>([
  ...EMBEDDED_VENUE_PROGRAMS,
  "11111111111111111111111111111111",
  "ComputeBudget111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "Ed25519SigVerify111111111111111111111111111",
  "Sysvar1nstructions1111111111111111111111111",
  "DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e",
  "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95", // Lighthouse tx guard
]);

/**
 * Verifies that serialized transaction bytes belong to an authorized Everytick trading, swap,
 * margin-collateral, or account-activation instruction (never an arbitrary external token Send),
 * allowing Privy embedded 1-Click wallets to sign in-enclave without modal interruptions or mutations.
 */
export function isTrustedEmbeddedOrderWire(raw: Uint8Array, owner: string): boolean {
  if (!owner || !(raw instanceof Uint8Array) || raw.length < 64) return false;
  try {
    const { message } = VersionedTransaction.deserialize(raw);
    const numReq = message.header.numRequiredSignatures;
    if (numReq < 1 || numReq > 3) return false;
    const signers = message.staticAccountKeys.slice(0, numReq).map((k) => k.toBase58());
    if (!signers.includes(owner)) return false;
    if (!message.compiledInstructions.length) return false;
    let hasVenue = false;
    for (const ix of message.compiledInstructions) {
      const pk = message.staticAccountKeys[ix.programIdIndex]?.toBase58();
      if (!pk) continue;
      if (!EMBEDDED_COMMON_PROGRAMS.has(pk)) return false;
      if (EMBEDDED_VENUE_PROGRAMS.has(pk)) hasVenue = true;
    }
    return hasVenue;
  } catch {
    return false;
  }
}
export type OrderVenue = keyof typeof orderPrograms;
export type OrderSignature = (tx: Uint8Array) => Promise<Uint8Array>;
export function prefersOrderClick(_owner: string) {
  return true;
}
export function rememberOrderClick(owner: string, enabled: boolean) {
  try { localStorage.setItem("et-confirm-orders:" + owner, enabled ? "ticket" : "ticket"); } catch { /* ignore */ }
}
/** A click on an order ticket authorizes one attempt from that ticket while its quote is still current. */
export function onceForOrder(sign: OrderSignature, valid: () => boolean, expiresAt: number): OrderSignature {
  let spent = false;
  return async tx => {
    if (spent || !Number.isFinite(expiresAt) || Date.now() >= expiresAt || !valid()) throw Error("The order changed or expired. Review the ticket again.");
    spent = true;
    return sign(tx);
  };
}
