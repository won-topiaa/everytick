import { test } from "node:test";
import assert from "node:assert/strict";
import { Horizons, PUBLIC_RPC, Pacer, pickRpcPrimary, sourceAddresses, historyIsApart, historyLanes, isOurs, listAcross, txAcross, type Ask, type SigInfo } from "./rpclanes.ts";

test("our node is the one on this machine or on our private network; a provider's is not", () => {
  for (const u of ["http://127.0.0.1:8899", "http://localhost:8899/", "http://10.0.3.7:8899", "http://172.31.4.2:8899", "http://192.168.1.5", "http://[::1]:8899", "http://node.internal:8899"]) assert.equal(isOurs(u), true, u);
  for (const u of ["https://mainnet.helius-rpc.com/?api-key=x", PUBLIC_RPC, "https://172.32.0.1", "https://11.0.0.1", "http://8.8.8.8", "not a url", ""]) assert.equal(isOurs(u), false, u);
});

test("history is asked of the lanes set aside for it, then the other outside lanes, then the public endpoint; never of our own node", () => {
  assert.deepEqual(historyLanes(["https://archive.example/rpc"], ["http://127.0.0.1:8899", "https://a.example/rpc", "https://a.example/rpc"]), ["https://archive.example/rpc", "https://a.example/rpc", PUBLIC_RPC]);
  assert.deepEqual(historyLanes([], ["http://127.0.0.1:8899"]), [PUBLIC_RPC]);
  assert.deepEqual(historyLanes([" ", ""], [PUBLIC_RPC]), [PUBLIC_RPC]);
});

test("the history lanes are a second place to ask unless the only endpoint is the public one", () => {
  assert.equal(historyIsApart([], ["http://127.0.0.1:8899", "https://a.example/rpc"]), true);
  assert.equal(historyIsApart([], ["https://a.example/rpc"]), true);          // the public endpoint is still behind it
  assert.equal(historyIsApart([], [PUBLIC_RPC]), false);
  assert.equal(historyIsApart(["https://archive.example/rpc"], [PUBLIC_RPC]), true);
});

// Three lanes as measured live: one keeps a day, one keeps less, the public one keeps everything.
const NOW = 1_800_000_000, HOUR = 3600;
const chain: SigInfo[] = Array.from({ length: 12 }, (_, i) => ({ signature: "s" + i, blockTime: NOW - i * 6 * HOUR, err: null }));   // s0 newest … s11 oldest, six hours apart
const A = "https://a.example/rpc", B = "https://b.example/rpc";
function lanesOf(down: string[] = []) {
  const keeps: Record<string, number> = { [A]: 4, [B]: 2, [PUBLIC_RPC]: chain.length };   // how many of the newest each lane still has
  const calls: string[] = [];
  const ask: Ask = async <T,>(url: string, method: string, params: unknown[]) => {
    calls.push(url === PUBLIC_RPC ? "public " + method : (url === A ? "A " : "B ") + method);
    if (down.includes(url)) return { ok: false };
    const has = chain.slice(0, keeps[url]);
    if (method === "getTransaction") { const hit = has.find((s) => s.signature === params[0]); return { ok: true, result: (hit ? { sig: hit.signature, from: url } : null) as T }; }
    const o = params[1] as { limit: number; before?: string; until?: string };
    let from = 0;
    if (o.before) { const i = has.findIndex((s) => s.signature === o.before); if (i < 0) return { ok: true, result: [] as T }; from = i + 1; }   // a node that does not know `before` lists nothing
    let rows = has.slice(from);
    if (o.until) { const j = rows.findIndex((s) => s.signature === o.until); if (j >= 0) rows = rows.slice(0, j); }                            // one that does not know `until` lists all it has
    return { ok: true, result: rows.slice(0, o.limit) as T };
  };
  return { ask, calls };
}
const LANES = [A, B, PUBLIC_RPC];

test("a wallet's list is carried on from lane to lane, down to the archive: what a short-memory lane keeps is not taken for the past", async () => {
  const { ask, calls } = lanesOf();
  const got = await listAcross(LANES, ask, "W", 300, null);
  assert.deepEqual(got.sigs.map((s) => s.signature), chain.map((s) => s.signature));
  assert.equal(got.whole, true);
  assert.deepEqual(calls, ["A getSignaturesForAddress", "B getSignaturesForAddress", "public getSignaturesForAddress"]);
});

test("a full list stops at the first lane that fills it", async () => {
  const { ask, calls } = lanesOf();
  const got = await listAcross(LANES, ask, "W", 3, null);
  assert.deepEqual(got.sigs.map((s) => s.signature), ["s0", "s1", "s2"]);
  assert.equal(got.whole, true);
  assert.deepEqual(calls, ["A getSignaturesForAddress"]);
});

test("when the archive does not answer the list is said to be short, not whole", async () => {
  const { ask } = lanesOf([PUBLIC_RPC]);
  const got = await listAcross(LANES, ask, "W", 300, null);
  assert.deepEqual(got.sigs.map((s) => s.signature), ["s0", "s1", "s2", "s3"]);
  assert.equal(got.whole, false);
});

test("a later look lists only what is new, and closes the stretch a short lane no longer keeps", async () => {
  const { ask } = lanesOf();
  // last look ended at s2, which every lane still knows of the first: nothing between is lost
  assert.deepEqual((await listAcross(LANES, ask, "W", 300, "s2")).sigs.map((s) => s.signature), ["s0", "s1"]);
  // last look ended at s8, older than the short lanes keep: they list all they have, the archive the rest down to s8
  const got = await listAcross(LANES, ask, "W", 300, "s8");
  assert.deepEqual(got.sigs.map((s) => s.signature), ["s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
  assert.equal(got.whole, true);
});

test("a lane that is down is passed over, and the list goes on with the next", async () => {
  const { ask } = lanesOf([A]);
  const got = await listAcross(LANES, ask, "W", 300, null);
  assert.deepEqual(got.sigs.map((s) => s.signature), chain.map((s) => s.signature));
  assert.equal(got.whole, true);
});

test("a transaction is taken from the first lane that has it; a lane that has shown it keeps nothing that old is not asked again", async () => {
  const { ask, calls } = lanesOf(), h = new Horizons(), now = () => NOW * 1000;
  assert.deepEqual(await txAcross(LANES, ask, "s1", {}, chain[1].blockTime, h, now), { sig: "s1", from: A });
  assert.deepEqual(calls, ["A getTransaction"]);
  calls.length = 0;
  assert.deepEqual(await txAcross(LANES, ask, "s9", {}, chain[9].blockTime, h, now), { sig: "s9", from: PUBLIC_RPC });
  assert.deepEqual(calls, ["A getTransaction", "B getTransaction", "public getTransaction"]);
  // older still: the two short lanes are known not to reach it
  calls.length = 0;
  assert.deepEqual(await txAcross(LANES, ask, "s11", {}, chain[11].blockTime, h, now), { sig: "s11", from: PUBLIC_RPC });
  assert.deepEqual(calls, ["public getTransaction"]);
  // newer than what they missed: they are asked as before
  calls.length = 0;
  await txAcross(LANES, ask, "s3", {}, chain[3].blockTime, h, now);
  assert.deepEqual(calls, ["A getTransaction"]);
});

test("only the archive's 'nothing' is final; when it cannot be asked the answer is 'not known yet'", async () => {
  const h = new Horizons(), now = () => NOW * 1000;
  assert.equal(await txAcross(LANES, lanesOf().ask, "nowhere", {}, NOW - 9 * HOUR, h, now), null);
  await assert.rejects(txAcross(LANES, lanesOf([PUBLIC_RPC]).ask, "s9", {}, chain[9].blockTime, new Horizons(), now));
  await assert.rejects(txAcross([A, B], lanesOf().ask, "s9", {}, chain[9].blockTime, new Horizons(), now));   // no archive among the lanes
  // a lane resting after a failure is not asked, and counts as not known
  await assert.rejects(txAcross(LANES, lanesOf().ask, "nowhere", {}, NOW - 9 * HOUR, new Horizons(), now, (u) => u !== PUBLIC_RPC));
});

test("a miss on a fresh transaction says nothing about how far back a lane keeps; an old note is forgotten", () => {
  const h = new Horizons(), now = NOW * 1000;
  h.miss(A, NOW - 60, now);
  assert.equal(h.lacks(A, NOW - 9 * HOUR, now), false);
  h.miss(A, NOW - 5 * HOUR, now);
  assert.equal(h.lacks(A, NOW - 9 * HOUR, now), true);
  assert.equal(h.lacks(A, NOW - 1 * HOUR, now), false);
  assert.equal(h.lacks(B, NOW - 9 * HOUR, now), false);
  assert.equal(h.lacks(A, NOW - 9 * HOUR, now + 11 * 60_000), false);
  assert.equal(h.lacks(A, null, now), false);
});

test("with one address the endpoint is asked no faster than its allowance", () => {
  const p = new Pacer([], 300);
  assert.equal(p.size, 1);
  assert.deepEqual([p.take(1000), p.take(1000), p.take(1000), p.take(2000)].map((t) => t!.at), [1000, 1300, 1600, 2000]);
});

test("with several addresses each has the allowance: requests are spread over them", () => {
  const p = new Pacer(["a", "b", "c"], 300);
  const got = [0, 0, 0, 0, 0, 0].map(() => p.take(1000)!);
  assert.deepEqual(got.map((t) => t.way), ["a", "b", "c", "a", "b", "c"]);
  assert.deepEqual(got.map((t) => t.at), [1000, 1000, 1000, 1300, 1300, 1300]);   // three at once, then three more a gap later
});

test("an address that was refused rests; the request goes on at once from another, and not twice from the same", () => {
  const p = new Pacer(["a", "b"], 300);
  const first = p.take(1000)!; assert.equal(first.way, "a");
  p.rest("a", 1000, 10_000);
  const second = p.take(1000, ["a"])!; assert.deepEqual(second, { way: "b", at: 1000 });
  assert.equal(p.take(1000, ["a", "b"]), null);            // every address tried for this request
  assert.deepEqual(p.take(1100), { way: "b", at: 1300 });   // the rested one is passed over while another is free sooner
  assert.equal(p.take(11_500)!.way, "a");                   // and is back after its rest
});

test("the addresses to call from are read strictly", () => {
  assert.deepEqual(sourceAddresses("172.31.17.54, 172.31.23.248,172.31.17.54"), ["172.31.17.54", "172.31.23.248"]);
  assert.deepEqual(sourceAddresses("10.0.0.300, host, 1.2.3, ::1, 1e1.2.3.4"), []);
  assert.deepEqual(sourceAddresses(undefined), []);
});
test("Solana 1.0's new public name and the old one are the same archive lane, never asked twice", () => {
  assert.deepEqual(historyLanes([], ["https://api.mainnet-beta.solana.com"]), ["https://api.mainnet-beta.solana.com"]);
  assert.deepEqual(historyLanes([], ["http://127.0.0.1:8899"]), ["https://api.mainnet.solana.com"]);
});

test("pickRpcPrimary reclaims local primary RPC immediately once probed healthy", () => {
  const urls = ["http://127.0.0.1:8899", "https://fallback.example/rpc"];
  assert.equal(pickRpcPrimary(urls, 1, () => undefined), 1);
  assert.equal(pickRpcPrimary(urls, 1, () => false), 1);
  assert.equal(pickRpcPrimary(urls, 1, (u) => u === urls[0]), 0);
  assert.equal(pickRpcPrimary(urls, 0, () => true), 0);
});
