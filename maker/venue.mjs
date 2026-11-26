/**
 * Phoenix access for the maker: prices, market rules, the maker account's state, and signed quote updates.
 * The maker trades from an isolated subaccount of the owner's trader account (MAKER_SUBACCOUNT, default 97),
 * so it never touches the owner's cross account or its one-click key, and a loss is capped at what was
 * moved into it. The delegate signs and pays fees; withdrawals stay owner-only.
 *
 * Execution fast-path:
 *  - Multi-RPC pool (local Frankfurt Agave node first, comma-separated failover endpoints behind it).
 *  - Local chain reader for subaccount collateral, position, and resting orderbook orders (~2 ms, REST fallback).
 *  - 1.5 s cached blockhash so quote updates never wait on a synchronous getLatestBlockhash RTT.
 *  - Parallel Helius Frankfurt SWQoS + multi-RPC fanout with bounded rebroadcast.
 */
import { ComputeBudgetProgram, Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { AccountRole } from "@solana/kit";
import * as phoenix from "@ellipsis-labs/rise";

export const MAKER_PDA = 0;
export const MAKER_SUB = Math.max(1, Math.min(100, Number(process.env.MAKER_SUBACCOUNT || 97)));

export const SWQOS_URL = process.env.MAKER_SWQOS_URL || "https://fra-sender.helius-rpc.com/fast?mev-protect=true&swqos_only=true";
export const SWQOS_TIP_LAMPORTS = Math.max(0, Number(process.env.MAKER_SWQOS_TIP_LAMPORTS ?? 5_000));
export const HELIUS_TIP_ACCOUNTS = [
  "4ACfpUFoaSD9bfPdeu6DBt89gB6ENTeHBXCAi87NhDEE",
  "D2L6yPZ2FmmmTKPgzaMKdhu6EWZcTpLy1Vhx8uvZe7NZ",
  "9bnz4RShgq1hAnLnZbP8kbgBg1kEmcJBYQq3gQbmnSta",
  "5VY91ws6B2hMmBFRsXkoAAdsPHBJwRfBht4DXox3xkwn",
  "2nyhqdwKcJZR2vcqCyrYsaPVdAnFoJjiksCXJ7hfEYgD",
  "2q5pghRs6arqVjRvT5gfgWfWcHWmw1ZuCzphgd5KfWGJ",
  "wyvPkWjVZz1M8fHQnMMCDTQDbkManefNNhweYk5WkcF",
  "3KCKozbAaF75qEU33jtzozcJ29yJuaLJTy2jFdzUY8bT",
  "4vieeGHPYPG2MmyPRcYjdiDmmhN3ww7hsFNap8pVN3Ey",
  "4TQLFNWK8AovT1gFvda5jfw2oJeRMKEp7aH6MGBJ3or",
];

let tipCounter = 0;
export function pickTipAccount(index = tipCounter++) {
  return HELIUS_TIP_ACCOUNTS[Math.abs(index) % HELIUS_TIP_ACCOUNTS.length];
}

export function parseRpcUrls(rpc) {
  const list = String(rpc || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : ["https://api.mainnet-beta.solana.com"];
}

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

/** Decode a single Phoenix trader subaccount buffer into maker collateral/position for `assetId`. */
export function decodeMakerSubaccount(buf, assetId, baseLotsDecimals) {
  if (!buf) return { exists: false, collateral: 0, base: 0, entry: 0, splines: 0, hasEntry: false };
  const tr = phoenix.decodeTrader(new Uint8Array(buf));
  const collateral = Number(tr.state?.quoteLotCollateral ?? 0) / 1e6;
  const splines = Number(tr.numMarketsWithSplines ?? 0);
  const entryRow = (tr.positions?.entries || []).find((e) => Number(e.key) === Number(assetId));
  if (!entryRow) return { exists: true, collateral, base: 0, entry: 0, splines, hasEntry: false };
  const lots = Number(entryRow.value?.baseLotPosition ?? 0);
  const scale = Math.pow(10, Number(baseLotsDecimals) || 0);
  const base = lots / scale;
  const quote = Number(entryRow.value?.virtualQuoteLotPosition ?? 0) / 1e6;
  const entry = Math.abs(base) > 0 ? Math.abs(quote) / Math.abs(base) : 0;
  return { exists: true, collateral, base, entry: Number.isFinite(entry) ? entry : 0, splines, hasEntry: true };
}

export function createVenue({ api, rpc, cuPrice = 20_000, swqos = process.env.MAKER_SWQOS !== "0" }) {
  const base = api.replace(/\/$/, "");
  const rpcUrls = parseRpcUrls(rpc);
  const client = phoenix.createPhoenixClient({ apiUrl: base, rpcUrl: rpcUrls[0], ws: false });
  const conns = rpcUrls.map((url) => ({ url, conn: new Connection(url, "confirmed") }));
  let ready = null;
  const venueReady = () => (ready ||= client.exchange.ready());
  const get = async (path) => {
    const r = await fetch(base + path, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(path.split("?")[0] + " " + r.status);
    return r.json();
  };

  async function withRpc(fn) {
    let lastErr;
    for (const c of conns) {
      try { return await fn(c.conn, c.url); } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("all RPC endpoints failed");
  }

  let rules = { at: 0, map: new Map() };
  let slot = { at: 0, value: 0 };
  let bh = { at: 0, value: "" };
  const pdaCache = new Map();
  let gtiAddrs = { at: 0, list: [] };
  let gtiIndex = { at: 0, byAddress: new Map() };
  const bookCache = new Map();

  const pdaOf = (owner) => {
    let p = pdaCache.get(owner);
    if (!p) {
      p = phoenix.getPhoenixTraderSubaccountAddress({ authority: owner, traderPdaIndex: MAKER_PDA, subaccountIndex: MAKER_SUB }).then(String);
      pdaCache.set(owner, p);
      p.catch(() => pdaCache.delete(owner));
    }
    return p;
  };

  const gtiLookup = {
    fetchAccount: async (address) => {
      const info = await withRpc((c) => c.getAccountInfo(new PublicKey(String(address)), "confirmed"));
      if (!info?.data) throw new Error("account not found");
      return { data: new Uint8Array(info.data) };
    },
    addresses: { globalConfigurationAddress: phoenix.PHOENIX_GLOBAL_CONFIGURATION_ADDRESS, phoenixProgramAddress: phoenix.PHOENIX_PROGRAM_ADDRESS },
  };

  async function traderNodeId(traderAddr) {
    if (Date.now() - gtiIndex.at < 5000 && gtiIndex.byAddress.size) return gtiIndex.byAddress.get(traderAddr) ?? null;
    if (!gtiAddrs.list.length || Date.now() - gtiAddrs.at > 600_000) {
      gtiAddrs = { at: Date.now(), list: (await phoenix.getGlobalTraderIndexAddresses(gtiLookup)).map(String) };
    }
    const infos = await withRpc((c) => c.getMultipleAccountsInfo(gtiAddrs.list.map((a) => new PublicKey(a)), "confirmed"));
    if (infos.some((d) => !d?.data)) throw new Error("trader index missing");
    const gti = phoenix.decodeGlobalTraderIndex(infos.map((d) => new Uint8Array(d.data)));
    if (gti.header.numActiveArenas > gtiAddrs.list.length) { gtiAddrs = { at: 0, list: [] }; throw new Error("trader index grew"); }
    gtiIndex = { at: Date.now(), byAddress: new Map(gti.entries.map((e) => [String(e.trader), e.nodeIndex])) };
    return gtiIndex.byAddress.get(traderAddr) ?? null;
  }

  async function orderbookOnChain(marketPubkey) {
    const now = Date.now();
    const hit = bookCache.get(marketPubkey);
    if (hit && now - hit.at < 800) return hit.ob;
    const info = await withRpc((c) => c.getAccountInfo(new PublicKey(marketPubkey), "processed"));
    if (!info?.data) return null;
    const ob = phoenix.decodeOrderbook(new Uint8Array(info.data));
    bookCache.set(marketPubkey, { at: now, ob });
    return ob;
  }

  async function cachedBlockhash(force = false) {
    if (!force && bh.value && Date.now() - bh.at < 1500) return bh.value;
    const res = await withRpc((c) => c.getLatestBlockhash("confirmed"));
    bh = { at: Date.now(), value: res.blockhash };
    return bh.value;
  }

  async function sendSwqos(rawBase64) {
    const r = await fetch(SWQOS_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [rawBase64, { encoding: "base64", skipPreflight: true, maxRetries: 0 }] }),
    });
    const j = await r.json().catch(() => null);
    if (j?.error) throw new Error(j.error.message || "swqos error");
    if (!j?.result) throw new Error("swqos " + r.status);
    return j.result;
  }

  async function accountViaRest(owner, symbol) {
    const j = await get("/v1/trader/state/" + encodeURIComponent(owner) + "?traderPdaIndex=" + MAKER_PDA);
    const sub = (j.snapshot?.subaccounts || []).find((s) => s.subaccountIndex === MAKER_SUB);
    if (!sub) return { exists: false, collateral: 0, base: 0, entry: 0, orders: [] };
    const pos = (sub.positions || []).find((p) => p.symbol === symbol);
    const baseAmt = pos ? Number(pos.basePositionUnits ?? 0) : 0;
    const orders = (sub.orders || []).filter((o) => o.symbol === symbol || !o.symbol).flatMap((o) => (o.orders || [o]))
      .filter((o) => o && o.priceUsd != null && (o.status || "open") !== "cancelled")
      .map((o) => ({ side: String(o.side).toLowerCase().startsWith("b") ? "bid" : "ask", px: Number(o.priceUsd), base: Number(o.sizeRemainingUnits ?? 0), seq: String(o.orderSequenceNumber) }));
    return { exists: true, collateral: (Number(sub.collateral) || 0) / 1e6, base: baseAmt, entry: pos ? Number(pos.entryPriceUsd) || 0 : 0, orders };
  }

  return {
    /** mark and oracle for every market */
    async prices() {
      const j = await get("/v1/markets/stats/latest");
      const out = new Map();
      for (const m of j.markets || []) out.set(m.symbol, { mark: Number(m.mark_price) || 0, index: Number(m.oracle_price) || null, at: Number(m.timestamp_ms) || Date.now() });
      return out;
    },
    /** tick, lot, assetId, marketPubkey and whether the market takes orders, refreshed every 10 minutes */
    async rules(symbol) {
      if (Date.now() - rules.at > 600_000) {
        const rows = await get("/v1/view/exchange/markets");
        const map = new Map();
        for (const raw of rows) {
          const tickSize = Number(raw?.tickSize);
          const dec = Number(raw?.baseLotsDecimals);
          const tick = tickSize > 0 && Number.isFinite(dec) ? Math.pow(10, dec) / 1e6 * tickSize : 0.01;
          map.set(raw.symbol, {
            tick,
            lot: Number.isFinite(dec) ? Math.pow(10, -dec) : 0,
            dec: Number.isFinite(dec) ? dec : 0,
            assetId: Number.isInteger(Number(raw?.assetId)) ? Number(raw.assetId) : null,
            marketPubkey: raw?.marketPubkey || raw?.pubkey || raw?.address || null,
            status: String(raw.marketStatus || ""),
          });
        }
        rules = { at: Date.now(), map };
      }
      return rules.map.get(symbol) || null;
    },
    /** collateral, position and resting orders of the maker account (local chain first, REST fallback) */
    async account(owner, symbol) {
      try {
        const r = await this.rules(symbol);
        if (r && r.assetId != null) {
          const traderAddr = await pdaOf(owner);
          const info = await withRpc((c) => c.getAccountInfo(new PublicKey(traderAddr), "processed"));
          if (!info?.data) return { exists: false, collateral: 0, base: 0, entry: 0, orders: [] };
          const decoded = decodeMakerSubaccount(info.data, r.assetId, r.dec);
          if (decoded.splines === 0) {
            const orders = [];
            if (decoded.hasEntry && r.marketPubkey) {
              const nodeId = await traderNodeId(traderAddr);
              if (nodeId != null) {
                const ob = await orderbookOnChain(r.marketPubkey);
                if (!ob) throw new Error("orderbook unavailable");
                const obDec = Number(ob.header.baseLotsDecimals);
                const obTick = Number(ob.header.tickSizeInQuoteLotsPerBaseLot) / 1e6 * Math.pow(10, obDec);
                const scale = Math.pow(10, obDec);
                for (const [side, list] of [["bid", ob.bids], ["ask", ob.asks]]) {
                  for (const e of list) {
                    if (e.order.traderPositionId.traderId !== nodeId) continue;
                    orders.push({
                      side,
                      px: +(Number(e.orderId.priceInTicks) * obTick).toPrecision(12),
                      base: Number(e.order.numBaseLotsRemaining) / scale,
                      seq: String(e.orderId.orderSequenceNumber),
                    });
                  }
                }
              }
              return { exists: true, collateral: decoded.collateral, base: decoded.base, entry: decoded.entry, orders };
            }
            if (!decoded.hasEntry) {
              return { exists: true, collateral: decoded.collateral, base: 0, entry: 0, orders: [] };
            }
          }
        }
      } catch { /* fall through to Phoenix REST API */ }
      return accountViaRest(owner, symbol);
    },
    async slot() {
      if (Date.now() - slot.at > 2000) slot = { at: Date.now(), value: await withRpc((c) => c.getSlot("confirmed")) };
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
      const blockhash = await cachedBlockhash();
      const tx = new Transaction({ feePayer: delegate.publicKey, recentBlockhash: blockhash });
      tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }));
      tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPrice }));
      for (const ix of ixs) tx.add(toIx(ix));
      if (swqos && SWQOS_TIP_LAMPORTS > 0) {
        tx.add(SystemProgram.transfer({
          fromPubkey: delegate.publicKey,
          toPubkey: new PublicKey(pickTipAccount()),
          lamports: SWQOS_TIP_LAMPORTS,
        }));
      }
      tx.sign(delegate);
      const raw = tx.serialize();
      const rawB64 = Buffer.from(raw).toString("base64");
      const transports = conns.map((c) => c.conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }));
      if (swqos) transports.unshift(sendSwqos(rawB64));
      let sig;
      try {
        sig = await Promise.any(transports);
      } catch (agg) {
        bh = { at: 0, value: "" }; // invalidate blockhash cache on total send failure
        const firstErr = agg?.errors?.[0] || agg;
        throw firstErr;
      }
      // bounded fire-and-forget rebroadcast across primary RPC + SWQoS for fast slot inclusion
      for (const delayMs of [400, 800]) {
        setTimeout(() => {
          void conns[0].conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
          if (swqos) void sendSwqos(rawB64).catch(() => undefined);
        }, delayMs).unref?.();
      }
      return sig;
    },
    async solBalance(pubkey) { return (await withRpc((c) => c.getBalance(new PublicKey(pubkey), "confirmed"))) / 1e9; },
    /** send everything but the fee back to the owner; returns SOL sent */
    async sweepSol({ from, to }) {
      const lamports = await withRpc((c) => c.getBalance(from.publicKey, "confirmed"));
      const keep = 5_000; // the fee itself: the account ends at exactly zero, which rent allows
      if (lamports <= keep) return 0;
      const blockhash = await cachedBlockhash(true);
      const tx = new Transaction({ feePayer: from.publicKey, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: new PublicKey(to), lamports: lamports - keep }));
      tx.sign(from);
      await withRpc((c) => c.sendRawTransaction(tx.serialize(), { skipPreflight: false }));
      return (lamports - keep) / 1e9;
    },
  };
}
