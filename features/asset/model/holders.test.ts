import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { holderSummary, MAX_ROWS, shapeHolders, sharePct, type HolderContext, ownHolding, lockAddresses, lockSummary, shapeHolders as shapeWithLocks } from "./holders.ts";
import { lockDay, lockView, readJupLock } from "./locks.ts";

// The hundred largest holders as Jupiter's data host listed them on 2026-11-11, cut down to the fields read.
// Expected figures were worked out separately from the same files.
const load = (name: string): unknown => JSON.parse(readFileSync(new URL("./fixtures/holders/" + name + ".json", import.meta.url), "utf8"));
const near = (got: number | null | undefined, want: number, why: string) => assert.ok(got != null && Math.abs(got - want) < 1e-9, why + ": got " + got + ", want " + want);

const ANTHROPIC = "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw", JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const anthropic: HolderContext = { supply: 76803.39171126, price: 89.07, dev: "4wa8FTHDBLNf1DCAWhNbqJ5ZRGkV8TQX1TaF2VMpNttM" };
const jup: HolderContext = { supply: 1762602233.708113 / 0.25688346724769817, price: 0.2569, dev: "JUPhop9E8ZfdJ5FNHhxQt4uAih822Vs4QpqsWcewFbq" };

test("a pre-IPO token: wallets, pools named for what they are, and the concentration", () => {
  const b = shapeHolders(ANTHROPIC, load("anthropic"), anthropic, 1000);
  assert.equal(b.mint, ANTHROPIC);
  assert.equal(b.at, 1000);
  assert.equal(b.count, 90441);
  assert.equal(b.listed, 100);
  assert.equal(b.top.length, MAX_ROWS);
  // the largest holder is an unlabelled wallet with 19.47% of the supply
  assert.equal(b.top[0].address, "AuDS1jWvD2StHgkFfFUYaxa4rKQCjAqGayNSC1feixrV");
  assert.equal(b.top[0].kind, "wallet");
  assert.equal(b.top[0].label, null);
  near(b.top[0].share, 14955.81053762 / 76803.39171126, "largest holder's share");
  near(b.top[0].usd, 14955.81053762 * 89.07, "largest holder's worth");
  // third is the main USDC pool: listed where it ranks, named as a pool
  assert.equal(b.top[2].address, "4QobaAdVKMJzECYzdemPHZgYMxfHZX5fxvy4vQFcomJZ");
  assert.equal(b.top[2].kind, "pool");
  assert.equal(b.top[2].label, "Raydium CLMM pool");
  // the shared authority of Raydium's CPMM pools is a pool whatever else the source says of it ("influencer")
  assert.equal(b.top[4].kind, "pool");
  assert.equal(b.top[4].label, "Raydium CPMM pool");
  // the ten largest wallets: the same 52.70% Jupiter's own audit reports for this token
  near(b.top10, 0.5270344940594022, "ten largest wallets");
  assert.equal(b.wallets, 10);
  assert.deepEqual([b.pools.count, b.exchanges.count, b.locked.count], [13, 0, 0]);
  near(b.pools.share, 0.16005756609519303, "pools' share");
  assert.deepEqual({ by: b.funded?.by, wallets: b.funded?.wallets }, { by: "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9", wallets: 14 });
  near(b.funded?.share, 0.15735163452603382, "share of the wallets funded by one address");
  assert.equal(holderSummary(b), "90,441 holders. The ten largest wallets hold 52.7% of the supply; pools hold another 16.0%.");
});

test("a project token: its own wallets, exchanges, locks and a market maker", () => {
  const b = shapeHolders(JUP, load("jup"), jup);
  assert.equal(b.count, 836905);
  assert.deepEqual(b.top.slice(0, 2).map((h) => [h.kind, h.label]), [["named", "Jupiter Community Hot Wallet"], ["named", "Jupiter Team Cold Wallet"]]);
  near(b.top[0].share, 1700000000.10888 / jup.supply!, "largest holder's share");
  assert.deepEqual([b.pools.count, b.exchanges.count, b.locked.count], [0, 10, 8]);
  near(b.exchanges.share, 0.032901225871411255, "exchanges");
  near(b.locked.share, 0.03283561817138474, "locks");
  // a named wallet and a market maker are single holders: they count toward the ten largest
  near(b.top10, 0.643348972162572, "ten largest wallets");
  assert.equal(b.funded?.wallets, 4);
  assert.equal(holderSummary(b), "836,905 holders. The ten largest wallets hold 64.3% of the supply; exchanges hold another 3.3%, locks 3.3%.");
});

// made-up addresses in the real alphabet (no 0, O, I or l)
const A = (n: number) => "Wa11et" + String(n).replace(/0/g, "z").padStart(4, "1") + "1".repeat(30);
const row = (n: number, amount: unknown, more: object = {}) => ({ address: A(n), amount, ...more });

test("the deployer and our own launch findings are named before the source's marks", () => {
  const roles = new Map([[A(2), "sniper"], [A(3), "launch block"]]);
  const b = shapeHolders(JUP, { count: 5, holders: [
    row(1, 500), row(2, 400, { holderTags: ["bundler"] }), row(3, 300), row(4, 200, { walletCategories: ["influencer"] }),
    row(5, 100, { tags: [{ id: "CEX", name: "BINANCE" }] }),
  ] }, { supply: 10_000, price: 2, dev: A(1), roles });
  assert.deepEqual(b.top.map((h) => h.label), ["deployer", "sniper", "launch block", "influencer", "Binance"]);
  assert.deepEqual(b.top.map((h) => h.kind), ["wallet", "wallet", "wallet", "wallet", "exchange"]);
  // a deployer that is also a labelled address keeps both
  const c = shapeHolders(JUP, { holders: [row(1, 500, { tags: [{ id: "Lock", name: "Jupiter Lock" }] })] }, { supply: 10_000, price: null, dev: A(1) });
  assert.deepEqual([c.top[0].kind, c.top[0].label, c.top[0].usd], ["locked", "deployer, Jupiter Lock", null]);
  assert.equal(c.count, null, "the source gave no count: not guessed from one row");
});

test("labels are tidied, and an unknown kind of label is still shown", () => {
  const b = shapeHolders(JUP, { holders: [
    row(1, 9, { tags: [{ id: "CEX", name: "CRYPTO.COM" }] }), row(2, 8, { tags: [{ id: "CEX", name: "OKX" }] }),
    row(3, 7, { tags: [{ id: "Bonding Curve", name: "Raydium LaunchLab Bonding Curve" }] }),
    row(4, 6, { tags: [{ id: "Vault", name: "Treasury\u0000 vault  of ‮the project and a very long tail that goes on and on" }] }),
    row(5, 5, { tags: [{ id: "MM", name: "Wintermute" }] }), row(6, 4, { tags: [{ id: "Pool", name: "" }] }),
    row(7, 3, { tags: [{ id: "constructor", name: "Odd" }] }),
  ] }, { supply: 100, price: 1, dev: null });
  assert.deepEqual(b.top.map((h) => [h.kind, h.label]), [
    ["exchange", "Crypto.com"], ["exchange", "OKX"], ["pool", "Raydium LaunchLab bonding curve"],
    ["named", "Treasury vault of the project and a very"], ["maker", "Wintermute"], ["pool", "Pool"], ["named", "Odd"],
  ]);
});

test("rows that cannot be a holder are dropped; order is by amount whatever order they came in", () => {
  const b = shapeHolders(JUP, { count: 4, holders: [
    row(1, 10), row(2, 30), row(2, 99), { address: "not an address", amount: 50 }, row(3, 0), row(4, -5), row(5, "7"), row(6, NaN), null, "x", row(7, 20),
  ] }, { supply: 100, price: 1, dev: null });
  assert.deepEqual(b.top.map((h) => h.amount), [30, 20, 10]);
  assert.equal(b.listed, 3);
  assert.equal(b.count, 4);
  near(b.top10, 0.6, "all three");
  assert.equal(b.wallets, 3);
  assert.equal(holderSummary(b), "4 holders. The 3 wallets among the largest holders hold 60.0% of the supply.");
});

test("no share is shown against a supply that does not fit the amounts", () => {
  const list = { count: 3, holders: [row(1, 600), row(2, 300), row(3, 200)] };
  // unknown supply
  const a = shapeHolders(JUP, list, { supply: null, price: 2, dev: null });
  assert.deepEqual(a.top.map((h) => h.share), [null, null, null]);
  assert.equal(a.top10, null);
  assert.equal(a.top[0].usd, 1200, "worth does not need the supply");
  assert.equal(holderSummary(a), "3 holders. Its supply is not known right now, so shares of it are not shown.");
  // the holders listed add up to more than the supply: different units (a scaled token), so no shares at all
  const b = shapeHolders(JUP, list, { supply: 110, price: 2, dev: null });
  assert.equal(b.supply, null);
  assert.deepEqual(b.top.map((h) => h.share), [null, null, null]);
  // a hair over is rounding and timing, not a unit error
  const c = shapeHolders(JUP, list, { supply: 1090, price: 2, dev: null });
  assert.equal(c.supply, 1090);
  near(c.top[0].share, 600 / 1090, "share");
  assert.equal(c.top10, 1, "never more than all of it");
});

test("wallets funded by one address are reported from three up, pools and labelled addresses left out", () => {
  const f = (a: string) => ({ addressInfo: { fundingAddress: a } });
  const X = A(900), Y = A(901);
  const two = shapeHolders(JUP, { holders: [row(1, 10, f(X)), row(2, 10, f(X)), row(3, 10, f(Y))] }, { supply: 100, price: 1, dev: null });
  assert.equal(two.funded, null);
  const b = shapeHolders(JUP, { holders: [
    row(1, 10, f(X)), row(2, 10, f(X)), row(3, 10, f(X)), row(4, 10, f(Y)), row(5, 10, f(Y)),
    row(6, 10, { ...f(Y), tags: [{ id: "Pool", name: "Some Liquidity Pool" }] }), row(7, 10, { addressInfo: { fundingAddress: "nope" } }), row(8, 10, { addressInfo: null }),
  ] }, { supply: 1000, price: 1, dev: null });
  assert.deepEqual(b.funded, { by: X, wallets: 3, share: 0.03 });
});

test("nothing listed, and answers that are not a list", () => {
  for (const raw of [{ holders: [], count: 0 }, {}, null, "busy", { holders: "none" }, []]) {
    const b = shapeHolders(JUP, raw, jup);
    assert.equal(b.listed, 0);
    assert.deepEqual(b.top, []);
    assert.equal(b.count, 0);
    assert.equal(b.top10, null);
    assert.equal(holderSummary(b), "No holder list for this token yet.");
  }
});

test("only pools and locks among the largest", () => {
  const b = shapeHolders(JUP, { count: 2, holders: [row(1, 60, { tags: [{ id: "Pool", name: "Orca Liquidity Pool" }] }), row(2, 40, { tags: [{ id: "Lock", name: "Streamflow" }] })] }, { supply: 100, price: 1, dev: null });
  assert.equal(b.top10, null);
  assert.equal(holderSummary(b), "2 holders. None of the largest holders is a wallet: they are pools, exchanges and locks.");
});

test("a share as text", () => {
  assert.equal(sharePct(null), "—");
  assert.equal(sharePct(0), "0%");
  assert.equal(sharePct(0.0001), "<0.1%");
  assert.equal(sharePct(0.0005), "0.1%");
  assert.equal(sharePct(0.1947), "19.5%");
  assert.equal(sharePct(0.9996), "100%");
  assert.equal(sharePct(1), "100%");
});

test("the wallet's own holding is told in the list's own terms", () => {
  const row = (address: string, amount: number, share: number | null, usd: number | null) => ({ address, amount, share, usd, kind: "wallet", label: null }) as unknown as import("./holders.ts").Holder;
  const book = { mint: "M", top: [row("A", 1000, 0.10, 500), row("B", 400, 0.04, 200)] } as unknown as import("./holders.ts").HolderBook;
  // already one of the rows: that row's own figures, whatever amount the wallet lookup gave
  assert.deepEqual(ownHolding(book, "B", 399), { listed: true, amount: 400, share: 0.04, usd: 200 });
  // not listed: the same share and worth per token as the rows
  const me = ownHolding(book, "Z", 50)!;
  assert.equal(me.listed, false);
  assert.ok(Math.abs((me.share as number) - 0.005) < 1e-12);
  assert.ok(Math.abs((me.usd as number) - 25) < 1e-9);
  // holds none, or nonsense: no row
  assert.equal(ownHolding(book, "Z", 0), null);
  assert.equal(ownHolding(book, "Z", NaN), null);
  // the supply is not known (no row has a share): the amount alone
  const bare = { mint: "M", top: [row("A", 1000, null, null)] } as unknown as import("./holders.ts").HolderBook;
  assert.deepEqual(ownHolding(bare, "Z", 5), { listed: false, amount: 5, share: null, usd: null });
});

test("locks among JUP's real holders: their escrows are found, read, and summed up in a sentence", () => {
  const raw = JSON.parse(readFileSync(new URL("./fixtures/holders/jup.json", import.meta.url), "utf8"));
  const fx = JSON.parse(readFileSync(new URL("./fixtures/locks/jup.json", import.meta.url), "utf8")) as { accounts: { address: string; data: string }[] };
  const marked = lockAddresses(raw);
  assert.equal(marked.length, 8);
  for (const a of fx.accounts) assert.ok(marked.includes(a.address), a.address);
  assert.deepEqual(lockAddresses(raw, 2).length, 2);
  assert.deepEqual(lockAddresses(null), []);
  const now = Date.parse("2026-11-12T00:00:00Z");
  const locks = new Map(fx.accounts.map((a) => [a.address, lockView(readJupLock(Uint8Array.from(Buffer.from(a.data, "base64")))!, now)]));
  const book = shapeWithLocks("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", raw, { supply: 10_000_000_000, price: 0.26, dev: null, locks });
  // three of the eight were read: the soonest unlock is the smallest one's, on 31 Jan 2027; two can be cancelled
  assert.equal(book.locks?.read, 3); assert.equal(book.locks?.cancellable, 2);
  assert.equal(lockDay(book.locks!.next!.at), "31 Jan 2027");
  assert.ok(Math.abs(book.locks!.next!.share! - 10473690.96854 / 1e10) < 1e-9);
  assert.equal(lockSummary(book, lockDay), "Of the 3 locks read, the next unlock is on 31 Jan 2027, freeing 0.1% of the supply. 2 of them can be cancelled by their creator or recipient, which ends the lock.");
  // a row carries its lock only when it is one we read; nothing read, nothing said
  const row = book.top.find((h) => h.address === fx.accounts[0].address);
  if (row) assert.equal(row.lock?.cancel, "creator");
  const bare = shapeWithLocks("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", raw, { supply: 10_000_000_000, price: 0.26, dev: null });
  assert.equal(bare.locks, null); assert.equal(lockSummary(bare, lockDay), null);
  assert.ok(bare.top.every((h) => !h.lock));
});
