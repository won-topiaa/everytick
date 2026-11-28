import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { USDC } from "@/features/wallet/model/pnl";
import { rpc } from "@/lib/server/rpc";
import {
  MAX_SPONSORED_GAS_LAMPORTS,
  isSponsorReady,
  sponsorBalanceLamports,
  sponsorBudget,
  sponsorKeypair,
  verifyAutoFuelSponsorNet,
} from "@/lib/server/sponsor";
import { SOL, lookupTables, quote, swapPieces, toInstruction } from "./swap";

export const LOW_SOL_THRESHOLD = 0.006;
export const DEFAULT_AUTOFUEL_USDC = 1.5;
export const MIN_AUTOFUEL_USDC = 1.0;
export const MAX_AUTOFUEL_USDC = 10.0;
// Temporary wSOL ATA rent (0.00203928 SOL) lent by sponsor at ix 0 and repaid atomically by user at ix N+1.
const RENT_ADVANCE_LAMPORTS = 2_100_000;
const EST_AUTOFUEL_GAS_LAMPORTS = 120_000;

async function readWalletFuelBalances(wallet: string): Promise<{ lamports: number; usdc: number }> {
  const [balRes, tokRes] = await Promise.all([
    rpc<{ value: number }>("getBalance", [wallet, { commitment: "confirmed" }], 4000),
    rpc<{ value: { account: { data: { parsed?: { info?: { tokenAmount?: { uiAmount?: number } } } } } }[] }>(
      "getTokenAccountsByOwner",
      [wallet, { mint: USDC }, { encoding: "jsonParsed", commitment: "confirmed" }],
      5000,
    ),
  ]);
  const lamports = Math.max(0, Number(balRes?.value || 0));
  const usdc = (tokRes?.value || []).reduce(
    (sum, item) => sum + Math.max(0, Number(item?.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0)),
    0,
  );
  return { lamports, usdc };
}

export interface AutoFuelStatus {
  sponsorReady: boolean;
  walletSol: number;
  walletUsdc: number;
  needsFuel: boolean;
  canAutoFuel: boolean;
  suggestedUsdc: number;
  minSolThreshold: number;
}

export async function autoFuelStatus(wallet: string): Promise<AutoFuelStatus> {
  const [{ lamports, usdc }, sponsorReady] = await Promise.all([
    readWalletFuelBalances(wallet),
    isSponsorReady(),
  ]);
  const walletSol = lamports / 1e9;
  const needsFuel = walletSol < LOW_SOL_THRESHOLD;
  const canPayGas = lamports >= 2_200_000 || sponsorReady;
  return {
    sponsorReady,
    walletSol,
    walletUsdc: usdc,
    needsFuel,
    canAutoFuel: needsFuel && usdc >= MIN_AUTOFUEL_USDC && canPayGas,
    suggestedUsdc: Math.min(DEFAULT_AUTOFUEL_USDC, Math.max(MIN_AUTOFUEL_USDC, Math.floor(usdc * 100) / 100)),
    minSolThreshold: LOW_SOL_THRESHOLD,
  };
}

export async function buildAutoFuel(wallet: string, rawUsdc = DEFAULT_AUTOFUEL_USDC): Promise<{
  ok: true;
  tx: string;
  sponsored: boolean;
  usdcAmount: number;
  estSol: number;
  lastValidBlockHeight: number;
} | {
  ok: false;
  code: string;
  message: string;
}> {
  const usdcAmount = Math.max(MIN_AUTOFUEL_USDC, Math.min(MAX_AUTOFUEL_USDC, Number(rawUsdc) || DEFAULT_AUTOFUEL_USDC));
  const atoms = String(Math.round(usdcAmount * 1e6));
  const { lamports, usdc } = await readWalletFuelBalances(wallet);
  if (usdc < usdcAmount) {
    return {
      ok: false,
      code: "insufficient-usdc",
      message: `Auto-fuel needs at least $${usdcAmount.toFixed(2)} USDC in your wallet (found $${usdc.toFixed(2)}).`,
    };
  }

  const kp = sponsorKeypair();
  const sponsorBal = kp ? await sponsorBalanceLamports() : 0;
  const useSponsor = Boolean(
    kp
    && lamports < 3_000_000
    && sponsorBal >= 50_000_000
    && sponsorBudget.canSpend(wallet, EST_AUTOFUEL_GAS_LAMPORTS),
  );

  if (!useSponsor && lamports < 2_200_000) {
    return {
      ok: false,
      code: "needs-sponsor",
      message: "Wallet has 0 SOL for the first gas swap. Deposit 0.01 SOL once, or try again when gas sponsorship is active.",
    };
  }

  // Zero-fee USDC -> SOL gas top-up
  const q = await quote(USDC, SOL, atoms, 100, 48, { noFee: true });
  const outLamports = Number(q.outAmount || 0);
  if (!(outLamports > RENT_ADVANCE_LAMPORTS + 1_000_000)) {
    return {
      ok: false,
      code: "quote-too-small",
      message: "Auto-fuel swap output is too small for network fees. Try a slightly larger USDC amount.",
    };
  }

  const pieces = await swapPieces(q, wallet);
  const userKey = new PublicKey(wallet);
  const payerKey = useSponsor ? kp!.publicKey : userKey;

  const swapIxs = pieces.body.map(toInstruction);
  // Safety: Jupiter instructions must NEVER touch the sponsor account.
  if (useSponsor && swapIxs.some((ix) => ix.keys.some((k) => k.pubkey.equals(kp!.publicKey)))) {
    return { ok: false, code: "unsafe-route", message: "Auto-fuel route check failed. Try again." };
  }

  const budgetIxs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }),
  ];

  // When user has < 0.003 SOL, sponsor lends 0.0021 SOL for temporary wSOL ATA rent and user repays it atomically at end of tx.
  const instructions = useSponsor
    ? [
        ...budgetIxs,
        SystemProgram.transfer({ fromPubkey: kp!.publicKey, toPubkey: userKey, lamports: RENT_ADVANCE_LAMPORTS }),
        ...swapIxs,
        SystemProgram.transfer({ fromPubkey: userKey, toPubkey: kp!.publicKey, lamports: RENT_ADVANCE_LAMPORTS }),
      ]
    : [...budgetIxs, ...swapIxs];

  const [alts, bh] = await Promise.all([
    lookupTables(pieces.tables),
    rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }], 8000),
  ]);

  const msg = new TransactionMessage({
    payerKey,
    recentBlockhash: bh.value.blockhash,
    instructions,
  }).compileToV0Message(alts);

  const vtx = new VersionedTransaction(msg);
  const unsigned = vtx.serialize();
  if (unsigned.length > 1232) {
    return { ok: false, code: "tx-too-large", message: "Auto-fuel route exceeded transaction size. Try again." };
  }

  // Mandatory simulation before sponsor ever signs
  const sim = await rpc<{
    value: {
      err: unknown;
      logs?: string[];
      accounts?: ({ lamports?: number } | null)[];
    };
  }>(
    "simulateTransaction",
    [
      Buffer.from(unsigned).toString("base64"),
      {
        encoding: "base64",
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: "confirmed",
        ...(useSponsor ? { accounts: { encoding: "base64", addresses: [kp!.publicKey.toBase58()] } } : {}),
      },
    ],
    10_000,
  );

  if (!sim?.value || sim.value.err !== null) {
    return {
      ok: false,
      code: "sim-failed",
      message: "Could not verify the gas auto-fuel swap. Check your USDC balance and try again.",
    };
  }

  if (useSponsor) {
    const postSponsorLamports = Number(sim.value.accounts?.[0]?.lamports ?? -1);
    if (!verifyAutoFuelSponsorNet(sponsorBal, postSponsorLamports, MAX_SPONSORED_GAS_LAMPORTS)) {
      return {
        ok: false,
        code: "sponsor-guard",
        message: "Gas sponsor safety guard rejected this transaction.",
      };
    }
    vtx.sign([kp!]);
    sponsorBudget.record(wallet, Math.max(EST_AUTOFUEL_GAS_LAMPORTS, sponsorBal - postSponsorLamports));
  }

  return {
    ok: true,
    tx: Buffer.from(vtx.serialize()).toString("base64"),
    sponsored: useSponsor,
    usdcAmount,
    estSol: outLamports / 1e9,
    lastValidBlockHeight: bh.value.lastValidBlockHeight,
  };
}
