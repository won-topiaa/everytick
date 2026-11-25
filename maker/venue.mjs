/**
 * Phoenix access for the maker: prices, market rules, the maker account's state, and signed quote updates.
 * The maker trades from an isolated subaccount of the owner's trader account (MAKER_SUBACCOUNT, default 97),
 * so it never touches the owner's cross account or its one-click key, and a loss is capped at what was
 * moved into it. The delegate signs and pays fees; withdrawals stay owner-only.
 */
import { ComputeBudgetProgram, Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { AccountRole } from "@solana/kit";
import * as phoenix from "@ellipsis-labs/rise";

export const MAKER_PDA = 0;
export const MAKER_SUB = Math.max(1, Math.min(100, Number(process.env.MAKER_SUBACCOUNT || 97)));

function toIx(ix) {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programAddress || ix.programId),
    keys: (ix.accounts || ix.keys || []).map((a) => ({
      pubkey: new PublicKey(a.address || a.pubkey),
      isSigner: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER || a.isSigner === true,
      isWritable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER || a.isWritable === true,
    })),
    data: Buffer.from(ix.data),
  });
}

/** exact decimal text on a step grid (never exponent notation) */
export function onGrid(value, step) {
  const dec = step > 0 ? Math.max(0, Math.min(12, Math.ceil(-Math.log10(step) - 1e-9))) : 8;
  return Number(value).toFixed(dec);
}

/** A post-only packet: rejected rather than slid or crossed if it would take liquidity. */
export function postOnlyPacket(limit) {
  return {
    side: limit.side, priceInTicks: limit.priceInTicks, numBaseLots: limit.numBaseLots, clientOrderId: limit.clientOrderId,
    slide: false, lastValidSlot: limit.lastValidSlot, orderFlags: limit.orderFlags, cancelExisting: false,
  };
}

export function createVenue({ api, rpc, cuPrice = 20_000 }) {
  const base = api.replace(/\/$/, "");
  const client = phoenix.createPhoenixClient({ apiUrl: base, rpcUrl: rpc, ws: false });
  const conn = new Connection(rpc, "confirmed");
  let ready = null;
  const venueReady = () => (ready ||= client.exchange.ready());
  const get = async (path) => {
    const r = await fetch(base + path, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(path.split("?")[0] + " " + r.status);
    return r.json();
  };
  let rules = { at: 0, map: new Map() };
  let slot = { at: 0, value: 0 };

  return {
    /** mark and oracle for every market */
    async prices() {
      const j = await get("/v1/markets/stats/latest");
      const out = new Map();
      for (const m of j.markets || []) out.set(m.symbol, { mark: Number(m.mark_price) || 0, index: Number(m.oracle_price) || null, at: Number(m.timestamp_ms) || Date.now() });
      return out;
    },
    /** tick, lot and whether the market takes orders, refreshed every 10 minutes */
    async rules(symbol) {
      if (Date.now() - rules.at > 600_000) {
        const rows = await get("/v1/view/exchange/markets");
        const map = new Map();
        for (const raw of rows) {
          const tickSize = Number(raw?.tickSize);
          const dec = Number(raw?.baseLotsDecimals);
          const tick = tickSize > 0 && Number.isFinite(dec) ? Math.pow(10, dec) / 1e6 * tickSize : 0.01;
          map.set(raw.symbol, { tick, lot: Number.isFinite(dec) ? Math.pow(10, -dec) : 0, status: String(raw.marketStatus || "") });
        }
        rules = { at: Date.now(), map };
      }
      return rules.map.get(symbol) || null;
    },
    /** collateral, position and resting orders of the maker account */
    async account(owner, symbol) {
      const j = await get("/v1/trader/state/" + encodeURIComponent(owner) + "?traderPdaIndex=" + MAKER_PDA);
      const sub = (j.snapshot?.subaccounts || []).find((s) => s.subaccountIndex === MAKER_SUB);
      if (!sub) return { exists: false, collateral: 0, base: 0, entry: 0, orders: [] };
      const pos = (sub.positions || []).find((p) => p.symbol === symbol);
      const base = pos ? Number(pos.basePositionUnits ?? 0) : 0;
      const orders = (sub.orders || []).filter((o) => o.symbol === symbol || !o.symbol).flatMap((o) => (o.orders || [o]))
        .filter((o) => o && o.priceUsd != null && (o.status || "open") !== "cancelled")
        .map((o) => ({ side: String(o.side).toLowerCase().startsWith("b") ? "bid" : "ask", px: Number(o.priceUsd), base: Number(o.sizeRemainingUnits ?? 0), seq: String(o.orderSequenceNumber) }));
      return { exists: true, collateral: (Number(sub.collateral) || 0) / 1e6, base, entry: pos ? Number(pos.entryPriceUsd) || 0 : 0, orders };
    },
    async slot() {
      if (Date.now() - slot.at > 4000) slot = { at: Date.now(), value: await conn.getSlot("confirmed") };
      return slot.value;
    },
    /**
     * Replace the maker's quotes in one transaction: cancel everything resting in the market, then place
     * up to two post-only orders that expire on their own after `lifeSlots` if the service goes quiet.
     */
    async quote({ owner, delegate, symbol, bid, ask, lifeSlots = 150, tick = 0.01, lot = 0 }) {
      await venueReady();
      const lastValidSlot = BigInt((await this.slot()) + lifeSlots);
      const ixs = [await client.ixs.buildCancelAll({ authority: owner, positionAuthority: delegate.publicKey.toBase58(), symbol, traderPdaIndex: MAKER_PDA, traderSubaccountIndex: MAKER_SUB })];
      for (const [side, q] of [[phoenix.Side.Bid, bid], [phoenix.Side.Ask, ask]]) {
        if (!q) continue;
        const limit = await client.orderPackets.buildLimitOrderPacket({ symbol, side, priceUsd: onGrid(q.px, tick), baseUnits: onGrid(q.base, lot || 1e-8), lastValidSlot });
        ixs.push(await client.ixs.buildPlacePostOnlyOrder({ authority: owner, positionAuthority: delegate.publicKey.toBase58(), symbol, orderPacket: postOnlyPacket(limit), traderPdaIndex: MAKER_PDA, traderSubaccountIndex: MAKER_SUB }));
      }
      return this.send(delegate, ixs);
    },
    async cancelAll({ owner, delegate, symbol }) {
      await venueReady();
      const ix = await client.ixs.buildCancelAll({ authority: owner, positionAuthority: delegate.publicKey.toBase58(), symbol, traderPdaIndex: MAKER_PDA, traderSubaccountIndex: MAKER_SUB });
      return this.send(delegate, [ix]);
    },
    /** reduce-only IOC to flatten after a stop */
    async flatten({ owner, delegate, symbol, base, mark }) {
      if (!(Math.abs(base) > 0)) return null;
      await venueReady();
      const side = base > 0 ? phoenix.Side.Ask : phoenix.Side.Bid;
      const limit = base > 0 ? mark * 0.98 : mark * 1.02;
      if (phoenix.OrderFlags.ReduceOnly == null) throw new Error("reduce-only is unavailable");
      const r = await this.rules(symbol);
      const packet = await client.orderPackets.buildMarketOrderPacket({ symbol, side, baseUnits: onGrid(Math.abs(base), r?.lot || 1e-8), priceLimitUsd: onGrid(limit, r?.tick || 0.01), orderFlags: phoenix.OrderFlags.ReduceOnly });
      const ix = await client.ixs.buildPlaceMarketOrder({ authority: owner, positionAuthority: delegate.publicKey.toBase58(), symbol, orderPacket: packet, traderPdaIndex: MAKER_PDA, traderSubaccountIndex: MAKER_SUB });
      return this.send(delegate, [ix]);
    },
    async send(delegate, ixs) {
      const { blockhash } = await conn.getLatestBlockhash("confirmed");
      const tx = new Transaction({ feePayer: delegate.publicKey, recentBlockhash: blockhash });
      tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }));
      tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPrice }));
      for (const ix of ixs) tx.add(toIx(ix));
      tx.sign(delegate);
      return conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 2 });
    },
    async solBalance(pubkey) { return (await conn.getBalance(new PublicKey(pubkey), "confirmed")) / 1e9; },
    /** send everything but the fee back to the owner; returns SOL sent */
    async sweepSol({ from, to }) {
      const lamports = await conn.getBalance(from.publicKey, "confirmed");
      const keep = 5_000; // the fee itself: the account ends at exactly zero, which rent allows
      if (lamports <= keep) return 0;
      const { blockhash } = await conn.getLatestBlockhash("confirmed");
      const tx = new Transaction({ feePayer: from.publicKey, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: new PublicKey(to), lamports: lamports - keep }));
      tx.sign(from);
      await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
      return (lamports - keep) / 1e9;
    },
  };
}
