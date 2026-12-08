import "server-only";
import { readFileSync } from "node:fs";
import type { Keypair } from "@solana/web3.js";
import { rpc } from "./rpc";
import {
  MAX_SPONSORED_GAS_LAMPORTS,
  MIN_SPONSOR_BALANCE_LAMPORTS,
  SponsorBudget,
  isSponsorUntouched,
  parseSponsorKeypair,
  verifyAutoFuelSponsorNet,
} from "../sponsor-guard";

export {
  MAX_SPONSORED_GAS_LAMPORTS,
  MIN_SPONSOR_BALANCE_LAMPORTS,
  SponsorBudget,
  isSponsorUntouched,
  parseSponsorKeypair,
  verifyAutoFuelSponsorNet,
};

let cachedKey: Keypair | null | undefined;
export function sponsorKeypair(): Keypair | null {
  if (cachedKey !== undefined) return cachedKey;
  const inline = process.env.GAS_SPONSOR_SECRET || "";
  if (inline.trim()) {
    cachedKey = parseSponsorKeypair(inline);
    return cachedKey;
  }
  const file = (process.env.GAS_SPONSOR_KEYPAIR_FILE || "").trim();
  if (file) {
    try {
      cachedKey = parseSponsorKeypair(readFileSync(file, "utf8"));
      return cachedKey;
    } catch {
      cachedKey = null;
      return null;
    }
  }
  cachedKey = null;
  return null;
}

export function sponsorPubkey(): string | null {
  return sponsorKeypair()?.publicKey.toBase58() ?? null;
}

let balCache: { at: number; lamports: number } | null = null;
export async function sponsorBalanceLamports(fresh = false): Promise<number> {
  const kp = sponsorKeypair();
  if (!kp) return 0;
  const now = Date.now();
  if (!fresh && balCache && now - balCache.at < 30_000) return balCache.lamports;
  try {
    const res = await rpc<{ value: number }>("getBalance", [kp.publicKey.toBase58(), { commitment: "confirmed" }], 3000);
    const lamports = Math.max(0, Number(res?.value || 0));
    balCache = { at: now, lamports };
    return lamports;
  } catch {
    return balCache?.lamports ?? 0;
  }
}

export const sponsorBudget = new SponsorBudget();

export async function isSponsorReady(): Promise<boolean> {
  if (!sponsorKeypair()) return false;
  return (await sponsorBalanceLamports()) >= MIN_SPONSOR_BALANCE_LAMPORTS && sponsorBudget.globalRemaining() > MAX_SPONSORED_GAS_LAMPORTS;
}
