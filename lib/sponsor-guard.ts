import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";

export const MIN_SPONSOR_BALANCE_LAMPORTS = 50_000_000; // 0.05 SOL floor so sponsor never hits rent edge
export const DEFAULT_DAILY_BUDGET_LAMPORTS = Math.max(
  10_000_000,
  Math.floor(Number(process.env.GAS_SPONSOR_DAILY_SOL || 0.5) * 1e9),
);
export const PER_WALLET_DAILY_LAMPORTS = 5_000_000; // 0.005 SOL/wallet/24h (~100 gasless orders)
export const PER_WALLET_DAILY_TXS = 40;
export const MAX_SPONSORED_GAS_LAMPORTS = 350_000; // 0.00035 SOL cap per tx

export function parseSponsorKeypair(raw: string): Keypair | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed) && parsed.length === 64 && parsed.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return Keypair.fromSecretKey(Uint8Array.from(parsed));
    }
  } catch { /* not a JSON byte array */ }
  return null;
}

/**
 * Guarantees NO instruction references the sponsor account.
 * When true, the sponsor can ONLY pay Solana's native transaction fee as feePayer — zero SOL transfer or rent drain is possible.
 */
export function isSponsorUntouched(ixs: TransactionInstruction[], sponsor: PublicKey): boolean {
  return !ixs.some((ix) => ix.keys.some((k) => k.pubkey.equals(sponsor)));
}

/**
 * Verifies that after simulating an atomic rent-advance + swap + rent-repay transaction,
 * the sponsor wallet's net lamport outflow is strictly bounded to transaction gas.
 */
export function verifyAutoFuelSponsorNet(
  preLamports: number,
  postLamports: number,
  maxGasLamports = MAX_SPONSORED_GAS_LAMPORTS,
): boolean {
  if (!Number.isFinite(preLamports) || !Number.isFinite(postLamports) || preLamports <= 0 || postLamports < 0) return false;
  const spent = preLamports - postLamports;
  return spent >= 0 && spent <= maxGasLamports;
}

interface WalletUse {
  day: number;
  lamports: number;
  count: number;
}

export class SponsorBudget {
  private day = 0;
  private globalSpent = 0;
  private wallets = new Map<string, WalletUse>();
  private readonly globalCap: number;
  private readonly walletCap: number;
  private readonly walletTxCap: number;

  constructor(
    globalCap = DEFAULT_DAILY_BUDGET_LAMPORTS,
    walletCap = PER_WALLET_DAILY_LAMPORTS,
    walletTxCap = PER_WALLET_DAILY_TXS,
  ) {
    this.globalCap = globalCap;
    this.walletCap = walletCap;
    this.walletTxCap = walletTxCap;
  }

  private roll(now: number) {
    const d = Math.floor(now / 86_400_000);
    if (d !== this.day) {
      this.day = d;
      this.globalSpent = 0;
      this.wallets.clear();
    }
  }

  globalRemaining(now = Date.now()): number {
    this.roll(now);
    return Math.max(0, this.globalCap - this.globalSpent);
  }

  canSpend(wallet: string, estLamports: number, now = Date.now()): boolean {
    this.roll(now);
    const cost = Math.max(0, Math.ceil(estLamports));
    if (cost > MAX_SPONSORED_GAS_LAMPORTS) return false;
    if (this.globalSpent + cost > this.globalCap) return false;
    const u = this.wallets.get(wallet);
    if (u && (u.count + 1 > this.walletTxCap || u.lamports + cost > this.walletCap)) return false;
    return true;
  }

  record(wallet: string, estLamports: number, now = Date.now()): void {
    this.roll(now);
    const cost = Math.max(0, Math.ceil(estLamports));
    this.globalSpent += cost;
    const prev = this.wallets.get(wallet);
    if (prev) {
      prev.lamports += cost;
      prev.count += 1;
    } else {
      if (this.wallets.size > 20_000) this.wallets.clear();
      this.wallets.set(wallet, { day: this.day, lamports: cost, count: 1 });
    }
  }
}
