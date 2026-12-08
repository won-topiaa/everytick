/**
 * Jupiter Perps through Jupiter's own perps API (perps-api.jup.ag, the one jup.ag uses; no key).
 *
 * The API prices the trade and returns an unsigned transaction paid by the trader. We check that transaction
 * (payer, programs), simulate it, and hand it to the wallet. It creates a request on chain that Jupiter's keeper
 * fills at the oracle price; when the API says its keeper must co-sign instead, the signed transaction goes back
 * through the API.
 */
import "server-only";
import { AddressLookupTableAccount, PublicKey, SystemProgram, Transaction, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { getMultiple, rpc } from "../../../../lib/server/rpc";
import { egressFetch } from "../../../../lib/server/egress";
import { pickTip, TIP_SWQOS } from "../tips";
import { FEE_NOTE, feeLabel, venueFee, venueFeeIx, venueFeeOn, type VenueFee } from "./fee";
import { refuseBuiltTx, worstPrice, type Built, type CloseRequest, type OpenRequest, type TradeMarket, type TradeQuote, type VenuePosition } from "@/features/perps/model/venuetrade";

const API = "https://perps-api.jup.ag/v1";
const UA = "everytick/1.0 (+https://everytick.xyz)";
const SOL = "So11111111111111111111111111111111111111112", USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const JUP_PERP_MARKETS: { symbol: string; mint: string }[] = [
  { symbol: "SOL", mint: SOL }, { symbol: "ETH", mint: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs" }, { symbol: "BTC", mint: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh" },
];
const num = (v: unknown) => { const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN; return Number.isFinite(n) ? n : null; };
async function call(path: string, body?: unknown, method = body ? "POST" : "GET", ms = 10_000): Promise<Record<string, unknown>> {
  let r: Response;
  try {
    r = await egressFetch(API + path, {
      lane: "trade",
      method,
      timeoutMs: ms,
      headers: { accept: "application/json", "user-agent": UA, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  catch { throw new Error("Jupiter Perps is not answering. Try again."); }
  const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  if (!r.ok || !j) {
    const code = String(j?.code || ""), msg = String(j?.message || "");
    if (code === "insufficient_funds") throw new Error("Not enough in the wallet for this order and its fees.");
    if (r.status === 429) throw new Error("Jupiter Perps is busy. Try again in a moment.");
    // a refusal Jupiter explains (size, leverage, liquidity) is passed on; ensure trailing period so sayWhy preserves it
    const clean = msg.replace(/^Validation error:\s*/, "").replace(/\s+/g, " ").trim().replace(/[.!?]*$/, "");
    throw new Error(r.status < 500 && clean ? "Jupiter: " + clean + "." : "Jupiter Perps could not build this order (the wallet may not hold enough for it).");
  }
  return j;
}

export interface JupDepthRow {
  symbol: string;
  mint: string;
  price: number;
  maxLeverage: number;
  minCollateralUsd: number;
  openFeeBps: number;
  maxPriceImpactBps: number;
  longAvailableUsd: number;
  shortAvailableUsd: number;
  longUtilizationPct: number;
  shortUtilizationPct: number;
  borrowYearLong: number;
  borrowYearShort: number;
}

let statsKept: { at: number; rows: TradeMarket[]; depths: JupDepthRow[] } | null = null;
export async function jupMarkets(): Promise<TradeMarket[]> {
  if (statsKept && Date.now() - statsKept.at < 4000) return statsKept.rows;
  const depths: JupDepthRow[] = [];
  const rows = await Promise.all(JUP_PERP_MARKETS.map(async (m): Promise<TradeMarket> => {
    const [s, pool] = await Promise.all([call("/market-stats?mint=" + m.mint, undefined, "GET", 5000).catch(() => null), call("/pool-info?mint=" + m.mint, undefined, "GET", 5000).catch(() => null)]);
    // each side's borrow, a percent per hour at the pool's utilization (Jupiter's fee docs)
    const bl = num(pool?.longBorrowRatePercent), bs = num(pool?.shortBorrowRatePercent);
    const price = num(s?.price);
    const longAvail = num(pool?.longAvailableLiquidity), shortAvail = num(pool?.shortAvailableLiquidity);
    if (price != null && price > 0) {
      depths.push({
        symbol: m.symbol,
        mint: m.mint,
        price,
        maxLeverage: 100,
        minCollateralUsd: 10,
        openFeeBps: (num(pool?.openFeePercent) ?? 0.06) * 100,
        maxPriceImpactBps: (num(pool?.maxPriceImpactFeePercent) ?? 0.94) * 100,
        longAvailableUsd: longAvail ?? 0,
        shortAvailableUsd: shortAvail ?? 0,
        longUtilizationPct: num(pool?.longUtilizationPercent) ?? 50,
        shortUtilizationPct: num(pool?.shortUtilizationPercent) ?? 50,
        borrowYearLong: bl != null ? (bl / 100) * 8760 : 0.12,
        borrowYearShort: bs != null ? (bs / 100) * 8760 : 0.12,
      });
    }
    return { venue: "jupiter", id: m.mint, symbol: m.symbol, name: m.symbol + "-PERP", price, maxLeverage: 100, minCollateralUsd: 10, pay: ["USDC", "SOL"], chartMint: m.mint, fundingYear: null,
      borrowYear: bl != null && bs != null ? { long: bl / 100 * 8760, short: bs / 100 * 8760 } : null };
  }));
  if (rows.some((r) => r.price != null)) statsKept = { at: Date.now(), rows, depths };
  return rows;
}
export async function jupDepths(): Promise<JupDepthRow[]> {
  await jupMarkets();
  return statsKept?.depths || [];
}
async function solPrice(): Promise<number | null> { return (await jupMarkets()).find((m) => m.symbol === "SOL")?.price ?? null; }

/**
 * Checks the API's transaction, adds our tip (and fee, when one is set) and simulates the result. The API answers
 * with a legacy transaction or a versioned one depending on the route; both are handled.
 */
async function attempt(b64: string, wallet: string, keeper: boolean, fee: VenueFee | null, withTip = true): Promise<{ tx: string; feeTaken: boolean }> {
  const raw = Buffer.from(b64, "base64");
  const payer = new PublicKey(wallet);
  const extra: TransactionInstruction[] = [];
  if (fee) extra.push(venueFeeIx(payer, fee));
  if (withTip) extra.push(SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(pickTip()), lamports: TIP_SWQOS }));
  let out = b64, changed = false, legacy: Transaction | null = null;
  try { legacy = Transaction.from(raw); } catch { legacy = null; }
  if (legacy) {
    const bad = refuseBuiltTx("jupiter", wallet, legacy.feePayer?.toBase58() || "", legacy.instructions.map((i) => i.programId.toBase58()));
    if (bad) throw new Error(bad);
    // nobody has signed yet, so the transaction can still take our transfers; with a keeper co-signing it is left as built
    if (!keeper && extra.length && legacy.compileMessage().header.numRequiredSignatures === 1) {
      legacy.add(...extra);
      const bytes = legacy.serialize({ requireAllSignatures: false, verifySignatures: false });
      if (bytes.length <= 1232) { out = bytes.toString("base64"); changed = true; }
    }
  } else {
    const tx = VersionedTransaction.deserialize(raw);
    const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
    // a program can only be named among the static keys, never through a lookup table
    const programs = tx.message.compiledInstructions.map((i) => keys[i.programIdIndex] || "?");
    const bad = refuseBuiltTx("jupiter", wallet, keys[0] || "", programs);
    if (bad) throw new Error(bad);
    if (!keeper && extra.length && tx.message.header.numRequiredSignatures === 1) {
      try {
        const tables = tx.message.addressTableLookups.map((l) => l.accountKey.toBase58());
        const accs = tables.length ? await getMultiple(tables) : { data: [] as (Buffer | null)[] };
        const alts = tables.map((k, i) => new AddressLookupTableAccount({ key: new PublicKey(k), state: AddressLookupTableAccount.deserialize(accs.data[i]!) }));
        const msg = TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: alts });
        msg.instructions.push(...extra);
        const bytes = new VersionedTransaction(msg.compileToV0Message(alts)).serialize();
        if (bytes.length <= 1232) { out = Buffer.from(bytes).toString("base64"); changed = true; }
      } catch { /* left exactly as Jupiter built it */ }
    }
  }
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [out, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 8000).catch(() => null);
  if (sim?.value.err) {
    const rawLogs = sim.value.logs || [];
    const logs = rawLogs.join("\n");
    if (/insufficient (lamports|funds)/i.test(logs)) throw new Error("Not enough in the wallet for this order and its fees.");
    const line = [...rawLogs].reverse().find((l) => /Error Message:/.test(l));
    const clean = line ? line.replace(/^.*Error Message:\s*/, "").trim().replace(/[.!?]*$/, "") : "";
    throw new Error(clean ? "Jupiter refused the order: " + clean + "." : "The order would fail on chain.");
  }
  return { tx: out, feeTaken: changed && !!fee };
}

/** Our fee or delivery tip must never be what stops an order: when it fails with them, fall back cleanly. */
async function finish(b64: string, wallet: string, keeper: boolean, fee: VenueFee | null): Promise<{ tx: string; feeTaken: boolean }> {
  try { return await attempt(b64, wallet, keeper, fee, true); }
  catch (e) {
    if (fee) {
      try { return await attempt(b64, wallet, keeper, null, true); } catch { /* try without tip below */ }
    }
    if (!keeper && /Not enough in the wallet/i.test(String((e as Error)?.message || ""))) {
      try { return await attempt(b64, wallet, keeper, null, false); } catch { /* surface original error */ }
    }
    throw e;
  }
}

export async function jupOpen(r: OpenRequest, opts?: { forceLegacy?: boolean }): Promise<Built> {
  const m = JUP_PERP_MARKETS.find((x) => x.mint === r.market);
  if (!m) throw new Error("This market is not available on Jupiter Perps.");
  const inputMint = r.pay === "SOL" ? SOL : USDC;
  const j = await call("/positions/increase", {
    // longs are backed by the asset itself, shorts by USDC: Jupiter converts the payment inside the same order
    collateralMint: r.side === "long" ? m.mint : USDC, inputMint, marketMint: m.mint,
    collateralTokenDelta: String(Math.round(r.amount * (r.pay === "SOL" ? 1e9 : 1e6))),
    leverage: String(Math.round(r.leverage * 10) / 10), maxSlippageBps: String(Math.round(r.slippageBps)), side: r.side, walletAddress: r.wallet,
    // "legacy": a request the wallet alone signs and a keeper fills, which can carry our fee and join Jito bundles.
    ...(venueFeeOn() || opts?.forceLegacy ? { transactionType: "legacy" } : {}),
  });
  const q = (j.quote || {}) as Record<string, unknown>;
  if (typeof j.serializedTxBase64 !== "string") throw new Error("Jupiter Perps did not return an order.");
  if (q.collateralLessThanFees === true) throw new Error("The collateral would not cover the fees. Use more collateral.");
  const sizeUsd = num(q.positionSizeUsd) ?? 0, entry = num(q.entryPriceUsd);
  const keeper = j.requireKeeperSignature === true;
  const fee = keeper ? null : venueFee(sizeUsd, await solPrice());
  const done = await finish(j.serializedTxBase64, r.wallet, keeper, fee);
  const tx = done.tx, taken = done.feeTaken ? fee : null;
  const quote: TradeQuote = {
    venue: "jupiter", market: m.mint, symbol: m.symbol, side: r.side, price: entry, worst: entry ? worstPrice(entry, r.side, r.slippageBps, true) : null,
    sizeUsd, collateralUsd: num(q.positionCollateralSizeUsd) ?? 0, leverage: num(q.leverage) ?? r.leverage, liq: num(q.liquidationPriceUsd),
    fees: [
      { label: "Open fee", usd: num(q.openFeeUsd) }, { label: "Price impact", usd: num(q.priceImpactFeeUsd) },
      ...(taken ? [{ label: feeLabel(taken), usd: taken.usd }] : []),
    ],
    notes: ["Jupiter's keeper fills the request at the oracle price within a few seconds. A request it cannot fill inside your price limit is closed and the payment returns to your wallet." + (taken ? " " + FEE_NOTE : "")],
  };
  return { quote, tx, submit: keeper ? "venue" : "send", action: "increase-position" };
}

export async function jupClose(r: CloseRequest, opts?: { fraction?: number; forceLegacy?: boolean }): Promise<Built> {
  const mine = await jupPositions(r.wallet);
  const pos = mine.find((p) => p.id === r.position);
  if (!pos) throw new Error("This position is not open in this wallet.");
  const frac = opts?.fraction != null ? Math.max(0.01, Math.min(1, opts.fraction)) : 1;
  const entire = frac >= 0.995;
  const sizeDeltaUsd = entire ? 0 : Math.max(10, pos.sizeUsd * frac);
  const collDeltaUsd = entire ? 0 : Math.max(0, (pos.collateralUsd ?? 0) * frac);
  const j = await call("/positions/decrease", {
    positionPubkey: r.position,
    entirePosition: entire,
    collateralUsdDelta: entire ? "0" : String(Math.round(collDeltaUsd * 1e6)),
    sizeUsdDelta: entire ? "0" : String(Math.round(sizeDeltaUsd * 1e6)),
    ...(venueFeeOn() || opts?.forceLegacy ? { transactionType: "legacy" } : {}),
    desiredMint: r.receive === "SOL" ? SOL : USDC, maxSlippageBps: String(Math.round(r.slippageBps)),
  });
  const q = (j.quote || {}) as Record<string, unknown>;
  if (typeof j.serializedTxBase64 !== "string") throw new Error("Jupiter Perps did not return an order.");
  const keeper = j.requireKeeperSignature === true;
  const closeUsd = entire ? pos.sizeUsd : sizeDeltaUsd;
  const fee = keeper ? null : venueFee(closeUsd, await solPrice());
  const done = await finish(j.serializedTxBase64, r.wallet, keeper, fee);
  const tx = done.tx, taken = done.feeTaken ? fee : null;
  return {
    quote: {
      venue: "jupiter", market: pos.market, symbol: pos.symbol, side: pos.side, price: pos.mark, worst: pos.mark ? worstPrice(pos.mark, pos.side, r.slippageBps, false) : null,
      sizeUsd: closeUsd, collateralUsd: 0, leverage: 0, liq: null,
      fees: [{ label: "Close fee", usd: num(q.closeFeeUsd) }, { label: "Price impact", usd: num(q.priceImpactFeeUsd) }, { label: "Borrow fee owed", usd: num(q.outstandingBorrowFeeUsd) }, ...(taken ? [{ label: feeLabel(taken), usd: taken.usd }] : [])],
      notes: ["You receive about $" + (num(q.transferAmountUsd) ?? 0).toFixed(2) + " in " + (r.receive === "SOL" ? "SOL" : "USDC") + " (profit and loss after fees: $" + (num(q.pnlAfterFeesUsd) ?? 0).toFixed(2) + ")."],
    },
    tx, submit: keeper ? "venue" : "send", action: "decrease-position",
  };
}

export async function jupPositions(wallet: string): Promise<VenuePosition[]> {
  const j = await call("/positions?walletAddress=" + wallet, undefined, "GET", 8000);
  const list = Array.isArray(j.dataList) ? (j.dataList as Record<string, unknown>[]) : [];
  return list.map((p): VenuePosition => {
    const m = JUP_PERP_MARKETS.find((x) => x.mint === p.marketMint);
    return {
      venue: "jupiter", id: String(p.positionPubkey), market: String(p.marketMint), symbol: m?.symbol || "?", side: p.side === "short" ? "short" : "long",
      sizeUsd: num(p.size) ?? 0, collateralUsd: num(p.collateral), collateralToken: p.collateralMint === USDC ? "USDC" : m?.symbol || null,
      entry: num(p.entryPrice), mark: num(p.markPrice), liq: num(p.liquidationPrice), pnlUsd: num(p.pnlAfterFeesUsd), leverage: num(p.leverage),
    };
  }).filter((p) => p.sizeUsd > 0);
}

/** Hands a transaction the trader signed back to Jupiter when its keeper has to co-sign. */
export async function jupExecute(action: string, signedTx: string): Promise<string> {
  if (!/^(increase|decrease)-position$/.test(action)) throw new Error("Unknown action.");
  const j = await call("/transaction/execute", { action, serializedTxBase64: signedTx }, "POST", 20_000);
  if (typeof j.txid !== "string") throw new Error("Jupiter did not confirm the order.");
  return j.txid;
}
