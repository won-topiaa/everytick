import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openStore } from "./store.mjs";
import { authorized, createMaker, QUOTE_MAX_AGE_SEC } from "./service.mjs";
import { delegateKeypair, newDelegate, openSecret, sealSecret } from "./keys.mjs";
import { onGrid, postOnlyPacket } from "./venue.mjs";

process.env.MAKER_MASTER_KEY = randomBytes(32).toString("base64");
const OWNER = "Bwner11111111111111111111111111111111111111";

function fakeVenue(clock) {
  const v = {
    mark: 100, index: 100, status: "active", sol: 1, stale: false, fail: false, calls: [],
    book: { exists: true, collateral: 1000, base: 0, entry: 0, orders: [] },
    async prices() { if (v.fail) throw new Error("down"); return new Map([["SOL", { mark: v.mark, index: v.index, at: (v.stale ? clock() - 60 : clock()) * 1000 }]]); },
    async rules() { if (v.fail) throw new Error("down"); return { tick: 0.01, lot: 0.01, status: v.status }; },
    async account() { if (v.fail) throw new Error("down"); return structuredClone(v.book); },
    async quote(q) { v.calls.push(["quote", q.delegate.publicKey.toBase58()]); v.book.orders = [q.bid && { side: "bid", ...q.bid }, q.ask && { side: "ask", ...q.ask }].filter(Boolean); return "sig"; },
    async cancelAll() { v.calls.push(["cancel"]); v.book.orders = []; return "sig"; },
    async flatten(f) { v.calls.push(["flatten", f.base]); return "sig"; },
    async solBalance() { return v.sol; },
    async sweepSol() { v.calls.push(["sweep"]); return 0.04; },
  };
  return v;
}

function setup(live = true) {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "maker-")), "p.sqlite"));
  let t = 1_800_000_000;
  const clock = () => t;
  const venue = fakeVenue(clock);
  const maker = createMaker({ store, venue, live, now: clock, log: { warn() {} } });
  const go = (mode = "live", params = {}) => { maker.handle("POST", "/prepare", { owner: OWNER, market: "SOL", mode, params }); maker.handle("POST", "/activate", { owner: OWNER }); };
  return { store, venue, maker, go, at: (s) => { t = s; }, get t() { return t; }, status: () => store.get(OWNER).status };
}

test("keys seal to their owner only", () => {
  const sealed = sealSecret(Buffer.from("secret"), OWNER);
  assert.equal(openSecret(sealed, OWNER).toString(), "secret");
  assert.throws(() => openSecret(sealed, "Someone1111111111111111111111111111111111"));
  const d = newDelegate(OWNER);
  assert.equal(delegateKeypair(d.sealed, OWNER).publicKey.toBase58(), d.pubkey);
});

test("the management API needs the shared secret", () => {
  assert.equal(authorized("abcdefghijklmnopq", "abcdefghijklmnopq"), true);
  assert.equal(authorized("abcdefghijklmnopX", "abcdefghijklmnopq"), false);
  assert.equal(authorized(undefined, "abcdefghijklmnopq"), false);
  assert.equal(authorized("x", ""), false);
});

test("quote, hold still, sample once a minute; status hides the sealed key", async () => {
  const s = setup();
  s.go("live", { spreadBps: 8 });
  await s.maker.tick();
  assert.equal(s.venue.calls[0][0], "quote");
  s.at(s.t + 5);
  await s.maker.tick();
  assert.equal(s.venue.calls.length, 1, "no requote while nothing drifted");
  assert.equal(s.store.db.prepare("SELECT COUNT(*) AS n FROM quote_samples").get().n, 1);
  const [, status] = s.maker.handle("GET", "/status", { owner: OWNER });
  assert.equal(status.account.status, "active");
  assert.equal("sealed" in status.account, false);
});

test("quotes are replaced before they expire, and old quotes earn nothing", async () => {
  const s = setup();
  s.go();
  await s.maker.tick();
  s.at(s.t + QUOTE_MAX_AGE_SEC + 1);
  await s.maker.tick();
  assert.equal(s.venue.calls.filter((c) => c[0] === "quote").length, 2);
  // a venue that keeps showing orders we no longer refresh must not keep paying points
  s.venue.quote = async () => "sig";
  for (let i = 0; i < 6; i++) { s.at(s.t + 60); await s.maker.tick(); }
  const n = s.store.db.prepare("SELECT COUNT(*) AS n FROM quote_samples").get().n;
  assert.ok(n <= 3, "samples stop once the quote is older than its life: " + n);
});

test("no sample until the venue shows both orders resting; a fresh unseen quote is not resent", async () => {
  const s = setup();
  s.go();
  s.venue.quote = async () => { s.venue.calls.push(["quote"]); return "sig"; };
  await s.maker.tick();
  s.at(s.t + 3);
  await s.maker.tick();
  assert.equal(s.venue.calls.length, 1);
  assert.equal(s.store.db.prepare("SELECT COUNT(*) AS n FROM quote_samples").get().n, 0);
});

test("a stale price pulls the quotes", async () => {
  const s = setup();
  s.go();
  await s.maker.tick();
  s.venue.stale = true; s.at(s.t + 10);
  await s.maker.tick();
  assert.deepEqual(s.venue.calls.at(-1), ["cancel"]);
  assert.equal(s.store.get(OWNER).reason, "price feed is stale");
});

test("the loss limit stops only once orders and position are really gone", async () => {
  const s = setup();
  s.go("live", { maxLossUsd: 10 });
  await s.maker.tick();
  s.at(s.t + 600);
  s.venue.book = { exists: true, collateral: 985, base: 3, entry: 100, orders: [{ side: "bid", px: 99.9, base: 1 }] };
  await s.maker.tick();
  assert.equal(s.status(), "stopping");
  s.venue.flatten = async (f) => { s.venue.calls.push(["flatten", f.base]); throw new Error("send failed"); };
  for (let i = 0; i < 4; i++) { s.at(s.t + 6); await s.maker.tick(); }
  assert.equal(s.status(), "stopping", "a failed flatten keeps it stopping");
  assert.ok(s.venue.calls.some((c) => c[0] === "cancel") && s.venue.calls.some((c) => c[0] === "flatten"));
  s.venue.book.base = 0;
  s.at(s.t + 6); await s.maker.tick();
  assert.equal(s.status(), "stopped");
});

test("low fee SOL degrades and pulls quotes, and a stop still goes through", async () => {
  const s = setup();
  s.go();
  await s.maker.tick();
  s.venue.sol = 0.001;
  s.maker.mem.get(OWNER).solAt = 0;
  s.at(s.t + 10); await s.maker.tick();
  assert.equal(s.status(), "degraded");
  assert.deepEqual(s.venue.calls.at(-1), ["cancel"]);
  s.maker.handle("POST", "/stop", { owner: OWNER });
  assert.equal(s.status(), "stopping");
  s.at(s.t + 10); await s.maker.tick();
  assert.equal(s.status(), "stopped");
});

test("venue trouble degrades and recovers on its own", async () => {
  const s = setup();
  s.go();
  await s.maker.tick();
  s.venue.fail = true;
  for (let i = 0; i < 12; i++) { s.at(s.t + 2); await s.maker.tick(); }
  assert.notEqual(s.status(), "stopped");
  s.venue.fail = false;
  s.venue.account = async () => { throw new Error("state 503"); };
  for (let i = 0; i < 12; i++) { s.at(s.t + 2); await s.maker.tick(); }
  assert.equal(s.status(), "degraded");
  s.venue.account = async () => structuredClone(s.venue.book);
  s.at(s.t + 2); await s.maker.tick();
  assert.equal(s.status(), "active");
});

test("an owner's stop during a tick is not overwritten", async () => {
  const s = setup();
  s.go();
  s.venue.account = async () => { s.maker.handle("POST", "/stop", { owner: OWNER }); return structuredClone(s.venue.book); };
  s.venue.sol = 0.001;
  await s.maker.tick();
  assert.equal(s.status(), "stopping");
});

test("a rotated delegate never signs again, and its SOL is swept back", async () => {
  const s = setup();
  s.go();
  await s.maker.tick();
  const first = s.venue.calls[0][1];
  s.maker.handle("POST", "/stop", { owner: OWNER });
  s.at(s.t + 5); await s.maker.tick(); // cancels
  s.at(s.t + 5); await s.maker.tick(); // sees nothing resting, stops
  assert.equal(s.status(), "stopped");
  s.go();
  s.at(s.t + 5); await s.maker.tick();
  const last = s.venue.calls.filter((c) => c[0] === "quote").at(-1)[1];
  assert.notEqual(last, first);
  assert.equal(last, s.store.get(OWNER).delegate);
  assert.equal(s.store.retired().length, 1);
  await s.maker.sweep();
  assert.equal(s.store.retired().length, 0);
});

test("paper accounts never touch the venue and never earn points", async () => {
  const s = setup();
  s.go("paper");
  await s.maker.tick();
  s.venue.mark = 99.9; s.at(s.t + 10);
  await s.maker.tick();
  assert.equal(s.venue.calls.length, 0);
  assert.ok(s.store.get(OWNER).paper_base > 0, "the bid filled on paper");
  assert.equal(s.store.db.prepare("SELECT COUNT(*) AS n FROM quote_samples").get().n, 0);
});

test("preparing live on a paper-only server is refused", () => {
  const s = setup(false);
  assert.equal(s.maker.handle("POST", "/prepare", { owner: OWNER, market: "SOL", mode: "live" })[0], 409);
});

test("bad input is refused", () => {
  const s = setup();
  assert.equal(s.maker.handle("GET", "/status", { owner: "x" })[0], 400);
  assert.equal(s.maker.handle("POST", "/prepare", { owner: OWNER, market: "SO L" })[0], 400);
  assert.equal(s.maker.handle("POST", "/pause", { owner: OWNER })[0], 404);
});

test("prices go out as exact decimals and orders as strict post-only", () => {
  assert.equal(onGrid(0.0000002, 1e-8), "0.00000020");
  assert.equal(onGrid(89.25, 0.01), "89.25");
  assert.equal(onGrid(5.6000000000000005, 0.01), "5.60");
  const p = postOnlyPacket({ side: 0, priceInTicks: 1n, numBaseLots: 2n, clientOrderId: 0n, lastValidSlot: 9n, orderFlags: 0, selfTradeBehavior: 1, matchLimit: null, cancelExisting: true });
  assert.equal(p.slide, false);
  assert.equal(p.cancelExisting, false);
  assert.equal("selfTradeBehavior" in p, false);
});
