// What Phoenix does with an account handed to a key, asked of mainnet by simulation (nothing is signed or sent):
//   node scripts/sim-handed-account.mjs <a wallet that has a Phoenix account with collateral> [subaccount=88]
// 1. the swap opt-out on the wallet's own cross account: which way the toggle goes, read back from the account
// 2. opening an isolated subaccount, moving collateral into it and handing it to a key (the maker's set-up)
// 3. what that key can do there (a market order with a take profit and a stop) and that a second market is refused
// 4. what the key cannot do: move the collateral, pull more from the cross account, trade in the cross account
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { AccountRole } from "@solana/kit";
import * as venue from "@ellipsis-labs/rise";

const owner = process.argv[2], SUB = Number(process.argv[3] || 88);
if (!owner) { console.error("give a wallet"); process.exit(2); }
const api = (process.env.DATA_API_URL || "https://perp-api.phoenix.trade").replace(/\/$/, ""), rpc = process.env.SOLANA_RPC || "https://api.mainnet-beta.solana.com";
const client = venue.createPhoenixClient({ apiUrl: api, rpcUrl: rpc, ws: false });
await client.exchange.ready();
const conn = new Connection(rpc, "confirmed");
const toIx = (ix) => new TransactionInstruction({ programId: new PublicKey(ix.programAddress || ix.programId), keys: (ix.accounts || ix.keys || []).map((a) => ({ pubkey: new PublicKey(a.address || a.pubkey), isSigner: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER || a.isSigner === true, isWritable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER || a.isWritable === true })), data: Buffer.from(ix.data) });
const delegate = Keypair.generate().publicKey.toBase58();
const addr = async (sub) => String(await client.pda.getTraderAddress({ authority: owner, traderPdaIndex: 0, subaccountIndex: sub }));
const cross = await addr(0), slot = await addr(SUB);

async function sim(name, ixs, watch = []) {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: new PublicKey(owner), recentBlockhash: blockhash });
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }));
  for (const ix of ixs) tx.add(toIx(ix));
  let wire;
  try { wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false }); } catch (e) { console.log(name, "→ does not fit one transaction:", String(e.message).slice(0, 90)); return null; }
  const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: [wire.toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "processed", accounts: { encoding: "base64", addresses: watch } }] }) }).then((x) => x.json());
  const v = r.result?.value;
  if (!v) { console.log(name, "→ no answer:", JSON.stringify(r.error || r).slice(0, 200)); return null; }
  const steps = (v.logs || []).filter((l) => /Instruction: |Phoenix|failed|error/i.test(l)).map((l) => l.replace(/^Program log: /, "")).slice(0, 14);
  console.log("\n" + name, "→", v.err ? "REFUSED " + JSON.stringify(v.err) : "accepted", "·", wire.length, "bytes ·", v.unitsConsumed, "CU");
  for (const s of steps) console.log("   ", s.slice(0, 150));
  const after = (v.accounts || []).map((a) => { try { return a ? venue.decodeTrader(new Uint8Array(Buffer.from(a.data[0], "base64"))) : null; } catch { return null; } });
  return { ok: !v.err, after };
}
const say = (t) => t ? { sub: t.traderSubaccountIndex, positionAuthority: String(t.positionAuthority), swapOff: t.disablePositionAuthoritySwap, maxPositions: Number(t.maxPositions), collateral: Number(t.state?.quoteLotCollateral ?? 0) / 1e6, positions: (t.positions?.entries || []).filter((e) => String(e.value.baseLotPosition) !== "0").length } : null;

const now = await conn.getMultipleAccountsInfo([new PublicKey(cross), new PublicKey(slot)]);
const crossNow = now[0] ? venue.decodeTrader(new Uint8Array(now[0].data)) : null;
console.log("owner", owner.slice(0, 6) + "…", "cross now:", JSON.stringify(say(crossNow)), "| slot", SUB, now[1] ? "exists" : "free");
if (!crossNow) process.exit(1);

// 1. which way the toggle goes
const T = venue.TraderPreferenceToggleTarget.PositionAuthoritySwap;
for (const set of [false, true]) {
  const ix = await venue.buildUpdateTraderPreferenceBits({ traderWallet: owner, traderPdaIndex: 0, traderSubaccountIndex: 0, toggles: [{ target: T, set }] });
  const r = await sim("1. cross account, toggle PositionAuthoritySwap set=" + set, [ix], [cross]);
  if (r?.after[0]) console.log("    after:", JSON.stringify(say(r.after[0])));
}

// 2. the set-up
const usd = 20;
const setup = [];
if (!now[1]) setup.push(await client.ixs.buildRegisterTrader({ authority: owner, marginType: venue.MarginType.Isolated, traderPdaIndex: 0, traderSubaccountIndex: SUB, traderPreferences: [venue.TraderPreferenceKind.DisablePositionAuthoritySwap] }));
else setup.push(await venue.buildUpdateTraderPreferenceBits({ traderWallet: owner, traderPdaIndex: 0, traderSubaccountIndex: SUB, toggles: [{ target: T, set: false }] }));
// a new subaccount cannot take collateral until it is given its parent's capabilities (without this: CapabilityDenied)
if (process.env.NO_SYNC !== "1") setup.push(await client.ixs.buildSyncParentToChild({ traderWallet: owner, traderPdaIndex: 0, traderSubaccountIndex: SUB }));
setup.push(await client.ixs.buildTransferCollateral({ authority: owner, traderPdaIndex: 0, srcSubaccountIndex: 0, dstSubaccountIndex: SUB, amount: BigInt(usd * 1e6) }));
// the opt-out is set after the capabilities are copied (given at registration, or before the copy, it read back as off)
if (process.env.NO_OPTOUT !== "1" && !now[1]) setup.push(await venue.buildUpdateTraderPreferenceBits({ traderWallet: owner, traderPdaIndex: 0, traderSubaccountIndex: SUB, toggles: [{ target: T, set: false }] }));
setup.push(await client.ixs.buildDelegateTrader({ traderWallet: owner, traderPdaIndex: 0, traderSubaccountIndex: SUB, newPositionAuthority: delegate }));
const s2 = await sim("2. set-up: open slot " + SUB + " with the opt-out, move $" + usd + ", hand it to a delegate", setup, [slot, cross]);
if (s2?.after[0]) console.log("    slot after:", JSON.stringify(say(s2.after[0])), "\n    delegate is the new key:", String(s2.after[0].positionAuthority) === delegate);

// 2b. as the relay builds it: the owner also makes room for the slot's exits before handing it over
{
  const g = [...setup.slice(0, -2), await client.ixs.buildCreateConditionalOrdersAccount({ authority: owner, payer: owner, traderPdaIndex: 0, traderSubaccountIndex: SUB }), ...setup.slice(-2)];
  const r = await sim("2b. set-up with the exits account made by the owner", g, [slot]);
  if (r?.after[0]) console.log("    slot after:", JSON.stringify(say(r.after[0])));
  const g2 = [...setup.slice(0, -2), await client.ixs.buildCreateConditionalOrdersAccount({ authority: owner, positionAuthority: owner, payer: owner, traderPdaIndex: 0, traderSubaccountIndex: SUB }), ...setup.slice(-2)];
  await sim("2c. the same, naming the owner as the position authority", g2, [slot]);
}
// 3. the delegate trades in it
const stats = await fetch(api + "/v1/markets/stats/latest").then((r) => r.json()).catch(() => null);
var mark = Number((stats?.markets || []).find((m) => m.symbol === "SOL")?.mark_price) || 0;
if (mark > 0) {
  const side = venue.Side.Bid, exit = venue.Side.Ask;
  const packet = await client.orderPackets.buildMarketOrderPacket({ symbol: "SOL", side, baseUnits: "0.5", priceLimitUsd: mark * 1.01, orderFlags: venue.OrderFlags.None });
  const tick = async (px) => (await client.orderPackets.buildLimitOrderPacket({ symbol: "SOL", side: exit, priceUsd: String(+px.toFixed(2)), baseUnits: "0.5" })).priceInTicks;
  const trig = async (dir, px, bps) => ({ triggerDirection: dir, tradeSide: exit, orderKind: venue.StopLossOrderKind.IOC, triggerPrice: await tick(px), slippageBps: bps });
  const order = [
    await client.ixs.buildCreateConditionalOrdersAccount({ authority: owner, positionAuthority: delegate, payer: owner, traderPdaIndex: 0, traderSubaccountIndex: SUB }),
    await client.ixs.buildPlaceMarketOrder({ authority: owner, positionAuthority: delegate, symbol: "SOL", orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: SUB }),
    await client.ixs.buildPlacePositionConditionalOrder({ authority: owner, positionAuthority: delegate, payer: owner, symbol: "SOL", greaterTriggerOrder: await trig(venue.Direction.GreaterThan, mark * 1.06, 100), lessTriggerOrder: await trig(venue.Direction.LessThan, mark * 0.97, 300), sizePercent: 100, traderPdaIndex: 0, traderSubaccountIndex: SUB }),
  ];
  const s3 = await sim("3. set-up, then the delegate buys 0.5 SOL at market with a take profit and a stop", [...setup, ...order], [slot]);
  if (s3?.after[0]) console.log("    slot after:", JSON.stringify(say(s3.after[0])));
  if (!s3) { const s3b = await sim("3b. set-up, then the delegate's market order alone", [...setup, order[1]], [slot]); if (s3b?.after[0]) console.log("    slot after:", JSON.stringify(say(s3b.after[0]))); }
  // a second market in the same isolated slot
  const p2 = await client.orderPackets.buildMarketOrderPacket({ symbol: "BTC", side, baseUnits: "0.0002", priceLimitUsd: (Number((stats.markets.find((m) => m.symbol === "BTC") || {}).mark_price) || 0) * 1.01, orderFlags: venue.OrderFlags.None });
  await sim("3c. a second market (BTC) in the same slot", [...setup, order[1], await client.ixs.buildPlaceMarketOrder({ authority: owner, positionAuthority: delegate, symbol: "BTC", orderPacket: p2, traderPdaIndex: 0, traderSubaccountIndex: SUB })], [slot]);
}

// 4. what the delegate can and cannot move. The instruction is the owner's, with the delegate put where the owner signs.
const asDelegate = (ix) => { let n = 0; const accounts = ix.accounts.map((a) => (String(a.address) === owner ? (n++, { ...a, address: delegate }) : a)); return { ix: { ...ix, accounts }, n }; };
try {
  const back = asDelegate(await client.ixs.buildTransferCollateralChildToParent({ authority: owner, traderPdaIndex: 0, childSubaccountIndex: SUB }));
  console.log("\n(4a: the owner's key replaced in", back.n, "places)");
  await sim("4a. the delegate returns the slot's collateral to the owner's own cross account", [...setup, back.ix], [slot, cross]);
  const pull = asDelegate(await client.ixs.buildTransferCollateral({ authority: owner, traderPdaIndex: 0, srcSubaccountIndex: 0, dstSubaccountIndex: SUB, amount: 50_000_000n }));
  console.log("\n(4b: the owner's key replaced in", pull.n, "places)");
  await sim("4b. the delegate pulls $50 more out of the owner's cross account into the slot", [...setup, pull.ix], [slot, cross]);
  const packet = await client.orderPackets.buildMarketOrderPacket({ symbol: "SOL", side: venue.Side.Bid, baseUnits: "0.5", priceLimitUsd: mark * 1.01, orderFlags: venue.OrderFlags.None });
  await sim("4c. the delegate places an order in the owner's cross account (not delegated to it)", [...setup, await client.ixs.buildPlaceMarketOrder({ authority: owner, positionAuthority: delegate, symbol: "SOL", orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex: 0 })], [cross]);
  const wd = await client.ixs.buildWithdrawIxs({ authority: owner, amount: 5_000_000n });
  const list = (wd.instructions || []).map((x) => asDelegate(x).ix);
  await sim("4d. the delegate withdraws $5 to a wallet", [...setup, ...list], [cross]);
} catch (e) { console.log("4. could not be built:", String(e.message).slice(0, 160)); }
process.exit(0);
