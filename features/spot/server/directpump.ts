/**
 * Local <5ms zero-hop Direct Pump.fun Bonding Curve + PumpSwap AMM transaction builder.
 *
 * Reads mint, bonding curve, and AMM reserves straight from our co-located 1ms Agave RPC
 * (127.0.0.1:8899) with zero external aggregator HTTP round-trips. Automatically returns
 * `{ ok: false, fallback: true }` for non-Pump tokens (Raydium, Meteora, Orca, LaunchLab, etc.)
 * or edge cases so `/api/swap/txd` falls back seamlessly to DFlow JIT / Metis.
 */
import "server-only";
import BN from "bn.js";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createCloseAccountInstruction,
  getAssociatedTokenAddressSync,
  unpackMint,
} from "@solana/spl-token";
import {
  OnlinePumpSdk,
  PUMP_SDK,
  getBuyTokenAmountFromSolAmount,
  getSellSolAmountFromTokenAmount,
} from "@pump-fun/pump-sdk";
import {
  OnlinePumpAmmSdk,
  PUMP_AMM_SDK,
  buyQuoteInput,
  canonicalPumpPoolPda,
  sellBaseInput,
} from "@pump-fun/pump-swap-sdk";
import { rpcUrls } from "@/lib/server/rpc";
import { FEE_BPS, TREASURY } from "./swap";
import { pickTip, TIP_DUAL, TIP_SWQOS } from "../../perps/server/tips";
import {
  DIRECT_PUMP_ALLOWLIST,
  applySlippageDown,
  computeDirectFeeLamports,
  splitDirectBuyLamports,
} from "../model/directpump";

const GLOBAL_TTL_MS = 60_000;

interface PumpStaticCache {
  at: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  global: any | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  feeConfig: any | null;
}

const g = globalThis as unknown as { __etPumpStatic?: PumpStaticCache; __etLocalConn?: Connection };
const staticCache: PumpStaticCache = (g.__etPumpStatic ??= { at: 0, global: null, feeConfig: null });

function localConnection(): Connection {
  if (!g.__etLocalConn) {
    const urls = rpcUrls();
    const local = urls.find((u) => /127\.0\.0\.1|localhost/.test(u)) || urls[0] || "http://127.0.0.1:8899";
    g.__etLocalConn = new Connection(local, { commitment: "confirmed", disableRetryOnRateLimit: true });
  }
  return g.__etLocalConn;
}

async function getPumpGlobals(online: OnlinePumpSdk) {
  if (staticCache.global && staticCache.feeConfig && Date.now() - staticCache.at < GLOBAL_TTL_MS) {
    return { global: staticCache.global, feeConfig: staticCache.feeConfig };
  }
  const [global, feeConfig] = await Promise.all([online.fetchGlobal(), online.fetchFeeConfig()]);
  staticCache.global = global;
  staticCache.feeConfig = feeConfig;
  staticCache.at = Date.now();
  return { global, feeConfig };
}

export interface DirectPumpRequest {
  user: string;
  mint: string;
  side: "buy" | "sell";
  /** For buy: gross SOL lamports. For sell: token base-unit atoms. */
  amountAtoms: string;
  slippageBps?: number;
  priority?: "normal" | "fast" | "turbo";
  closeEmptyAta?: boolean;
}

export type DirectPumpResult =
  | {
      ok: true;
      tx: string;
      route: "pump-direct" | "pumpswap-direct";
      expectedOut: string;
      minOut: string;
      feeLamports: string;
      units: number;
      blockHeight: number;
      latencyMs: number;
    }
  | {
      ok: false;
      fallback: boolean;
      reason: string;
    };

export async function buildDirectPumpSwap(req: DirectPumpRequest): Promise<DirectPumpResult> {
  const t0 = Date.now();
  try {
    const amountBig = BigInt(req.amountAtoms);
    if (amountBig <= 0n) return { ok: false, fallback: false, reason: "Amount must be positive." };

    const conn = localConnection();
    const user = new PublicKey(req.user);
    const mint = new PublicKey(req.mint);
    const buy = req.side === "buy";
    const slippageBps = Math.max(50, Math.min(2500, Math.round(req.slippageBps ?? 300)));

    const mintAcc = await conn.getAccountInfo(mint, "confirmed");
    if (!mintAcc) return { ok: false, fallback: true, reason: "mint not found" };
    const tokenProgram = mintAcc.owner;
    if (!tokenProgram.equals(TOKEN_PROGRAM_ID) && !tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) {
      return { ok: false, fallback: true, reason: "unsupported token program" };
    }
    const mi = unpackMint(mint, mintAcc, tokenProgram);

    const online = new OnlinePumpSdk(conn);
    const st = await online.fetchBuyState(mint, user, tokenProgram, NATIVE_MINT).catch(() => null);
    if (!st?.bondingCurve) {
      return { ok: false, fallback: true, reason: "not a Pump.fun mint" };
    }
    const curve = st.bondingCurve;
    if (
      (!curve.quoteMint.equals(NATIVE_MINT) && !curve.quoteMint.equals(PublicKey.default))
      || curve.isMayhemMode
    ) {
      return { ok: false, fallback: true, reason: "non-SOL or mayhem curve" };
    }

    const held = st.associatedUserAccountInfo ? st.associatedUserAccountInfo.data.readBigUInt64LE(64) : 0n;
    if (!buy && amountBig > held) {
      return { ok: false, fallback: false, reason: "Insufficient token balance." };
    }

    // Buy fee is taken upfront from gross SOL; sell fee is taken after swap from proceeds.
    const { netLamports: buyNetLamports, feeLamports: buyFeeLamports } = buy
      ? splitDirectBuyLamports(amountBig, FEE_BPS)
      : { netLamports: 0n, feeLamports: 0n };
    const swapInBig = buy ? buyNetLamports : amountBig;
    const sz = new BN(swapInBig.toString());

    let ixs: TransactionInstruction[] = [];
    let route: "pump-direct" | "pumpswap-direct" = "pump-direct";
    let expectedBig = 0n;
    let minOutBig = 0n;

    if (!curve.complete) {
      route = "pump-direct";
      const { global, feeConfig } = await getPumpGlobals(online);
      const args = {
        global,
        feeConfig,
        mintSupply: new BN(mi.supply.toString()),
        bondingCurve: curve,
        amount: sz,
        quoteMint: NATIVE_MINT,
      };
      const q = buy ? getBuyTokenAmountFromSolAmount(args) : getSellSolAmountFromTokenAmount(args);
      expectedBig = BigInt(q.toString());
      minOutBig = applySlippageDown(expectedBig, slippageBps);
      if (minOutBig <= 0n) return { ok: false, fallback: true, reason: "zero quote output" };

      const params = { ...st, mint, user, global, tokenProgram, slippage: 0 };
      ixs = buy
        ? await PUMP_SDK.buyInstructions({ ...params, amount: new BN(minOutBig.toString()), solAmount: sz })
        : await PUMP_SDK.sellInstructions({
            ...params,
            amount: sz,
            solAmount: new BN(minOutBig.toString()),
            mayhemMode: false,
            cashback: curve.isCashbackCoin,
          });
    } else {
      route = "pumpswap-direct";
      const poolKey = canonicalPumpPoolPda(mint);
      const ammState = await new OnlinePumpAmmSdk(conn).swapSolanaState(poolKey, user).catch(() => null);
      if (
        !ammState
        || !ammState.pool.baseMint.equals(mint)
        || !ammState.pool.quoteMint.equals(NATIVE_MINT)
        || ammState.pool.isMayhemMode
      ) {
        return { ok: false, fallback: true, reason: "no canonical PumpSwap SOL pool" };
      }
      const fields = {
        slippage: 0,
        baseReserve: ammState.poolBaseAmount,
        quoteReserve: ammState.poolQuoteAmount,
        virtualQuoteReserves: ammState.pool.virtualQuoteReserves,
        baseMintAccount: ammState.baseMintAccount,
        baseMint: ammState.baseMint,
        coinCreator: ammState.pool.coinCreator,
        creator: ammState.pool.creator,
        feeConfig: ammState.feeConfig,
        globalConfig: ammState.globalConfig,
        quoteMint: ammState.pool.quoteMint,
        isMayhemMode: false,
        creatorFeeBps: ammState.pool.creatorFeeBps,
      };
      const q = buy
        ? buyQuoteInput({ ...fields, quote: sz }).base
        : sellBaseInput({ ...fields, base: sz }).uiQuote;
      expectedBig = BigInt(q.toString());
      minOutBig = applySlippageDown(expectedBig, slippageBps);
      if (minOutBig <= 0n) return { ok: false, fallback: true, reason: "zero PumpSwap output" };

      ixs = buy
        ? await PUMP_AMM_SDK.buyInstructions(ammState, new BN(minOutBig.toString()), sz)
        : await PUMP_AMM_SDK.sellInstructions(ammState, sz, new BN(minOutBig.toString()));
    }

    if (!buy && req.closeEmptyAta && held === amountBig) {
      const tokenAta = getAssociatedTokenAddressSync(mint, user, false, tokenProgram);
      ixs.push(createCloseAccountInstruction(tokenAta, user, user, [], tokenProgram));
    }

    // Security check: only allow Pump/PumpSwap/Token/ATA/System/ComputeBudget and only user signer
    if (
      ixs.some(
        (ix) =>
          !DIRECT_PUMP_ALLOWLIST.has(ix.programId.toBase58())
          || ix.keys.some((k) => k.isSigner && !k.pubkey.equals(user)),
      )
    ) {
      return { ok: false, fallback: true, reason: "allowlist check failed" };
    }

    // Protocol fee in SOL (same model as swap.ts: pre-swap on buys, post-swap on sells)
    let feeLamports = 0n;
    if (TREASURY) {
      const treasuryPk = new PublicKey(TREASURY);
      if (buy && buyFeeLamports > 0n) {
        feeLamports = buyFeeLamports;
        ixs.unshift(SystemProgram.transfer({ fromPubkey: user, toPubkey: treasuryPk, lamports: Number(feeLamports) }));
      } else if (!buy) {
        const sellFee = computeDirectFeeLamports(expectedBig, FEE_BPS);
        if (sellFee > 0n && sellFee < minOutBig) {
          feeLamports = sellFee;
          ixs.push(SystemProgram.transfer({ fromPubkey: user, toPubkey: treasuryPk, lamports: Number(feeLamports) }));
        }
      }
    }

    // Priority compute budget + Helius SWQoS / Jito tip
    const prio = req.priority || "fast";
    const microLamports = prio === "turbo" ? 350_000 : prio === "fast" ? 120_000 : 25_000;
    const tipLamports = prio === "turbo" ? TIP_DUAL : TIP_SWQOS;
    const tipAccount = pickTip();
    if (tipAccount && tipLamports > 0) {
      ixs.push(SystemProgram.transfer({ fromPubkey: user, toPubkey: new PublicKey(tipAccount), lamports: tipLamports }));
    }
    ixs.unshift(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 280_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
    );

    const latest = await conn.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: user,
      recentBlockhash: latest.blockhash,
      instructions: ixs,
    }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    const serialized = tx.serialize();
    if (serialized.length > 1232) {
      return { ok: false, fallback: true, reason: "tx exceeds 1232 bytes" };
    }

    const sim = await conn.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed" });
    if (sim.value.err) {
      return {
        ok: false,
        fallback: true,
        reason: "direct sim rejected: " + JSON.stringify(sim.value.err).slice(0, 120),
      };
    }

    return {
      ok: true,
      tx: Buffer.from(serialized).toString("base64"),
      route,
      expectedOut: expectedBig.toString(),
      minOut: minOutBig.toString(),
      feeLamports: feeLamports.toString(),
      units: sim.value.unitsConsumed || 110_000,
      blockHeight: latest.lastValidBlockHeight,
      latencyMs: Date.now() - t0,
    };
  } catch (e) {
    return {
      ok: false,
      fallback: true,
      reason: String((e as Error).message || "direct pump error").slice(0, 160),
    };
  }
}
