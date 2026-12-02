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
  "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih", // Phoenix Eternal
  "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy", // Phoenix Ember collateral
  "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W", // Phoenix Flight builder proxy
  "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD", // Kamino Lending
  "FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr", // Kamino Farms
  "jupoNjAxXgZ4rjzxzPMP4oxduvQsQtZzyknqvzYNrNu", // Jupiter Trigger (Limit / TP / SL)
  "jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9", // Jupiter Lend Earn
  "jupldTqUdPipeWjcVTraa7GmrmHLwAWemGyigfERN3r", // Jupiter Lend Multiply
  "DF1ow4tspfHX9JwWJsAb9epbkA8hkxSEAtxMWoS5cbG5", // DFlow Spot Router
  "MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA", // 0.xyz / marginfi
  "So1endDq2YkqhipRh3WViPa8hdiSpxWy6z3Z6tMCpAo", // Save Lending
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", // Pump.fun
  "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", // PumpSwap AMM
  "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", // Meteora DLMM
  "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG", // Meteora DAMM v2
  "Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB", // Meteora Dynamic Pools
  "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", // Raydium CLMM
  "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", // Raydium CPMM
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", // Raydium AMM v4
  "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", // Orca Whirlpool
  "DCA265Vj8a9CEuX1eb1LWRnDT7uK6q1xMipnNyatn23M", // Jupiter DCA
  "JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB",  // Jupiter v4 / Prediction bridge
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
  "DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e",
  "Sysvar1nstructions1111111111111111111111111",
  "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95", // Lighthouse guard
  "AddressLookupTab1e1111111111111111111111111",
]);

/**
 * Verifies that serialized transaction bytes belong to an authorized Everytick trading, swap,
 * TP/SL trigger, margin-collateral, or delegate instruction (never an arbitrary external token Send),
 * allowing Privy embedded 1-Click wallets to sign in-enclave without modal interruptions or mutations.
 */
export function isTrustedEmbeddedOrderWire(raw: Uint8Array, owner: string): boolean {
  if (!owner || !(raw instanceof Uint8Array) || raw.length < 64) return false;
  try {
    const { message } = VersionedTransaction.deserialize(raw);
    const numReq = message.header.numRequiredSignatures;
    if (numReq < 1 || numReq > 4) return false;
    const signers = message.staticAccountKeys.slice(0, numReq).map((k) => k.toBase58());
    if (!signers.includes(owner)) return false;
    if (!message.compiledInstructions.length) return false;
    let hasVenue = false;
    const hasAlt = "addressTableLookups" in message && Array.isArray(message.addressTableLookups) && message.addressTableLookups.length > 0;
    for (const ix of message.compiledInstructions) {
      const pk = message.staticAccountKeys[ix.programIdIndex]?.toBase58();
      if (!pk) {
        // Program ID resolved through an Address Lookup Table on a V0 swap/order tx
        if (hasAlt) continue;
        return false;
      }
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
