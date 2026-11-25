import test from "node:test";
import assert from "node:assert/strict";
import { analyze, classify, clusterWallets, createsMint, funderOf, slotAt, tokenDeltas, type Rpc, type WalletNode } from "./intel.ts";

const MINT = "Mint111", DEV = "Dev111", POOL = "Pool11";
const bal = (owner: string, amt: number, accountIndex = 1) => ({ mint: MINT, owner, accountIndex, uiTokenAmount: { uiAmount: amt } });
function tx(keys: string[], pre: any[], post: any[], solPre: number[], solPost: number[]) {
  return { transaction: { message: { accountKeys: keys.map((pubkey) => ({ pubkey })) } }, meta: { err: null, preTokenBalances: pre, postTokenBalances: post, preBalances: solPre, postBalances: solPost } };
}

test("tokenDeltas: per-owner change, failed transactions ignored", () => {
  const t = tx(["A", "accA"], [bal(POOL, 100)], [bal(POOL, 60), bal("A", 40)], [5e9, 0], [4e9, 0]);
  assert.deepEqual(tokenDeltas(t, MINT).sort((a, b) => a.delta - b.delta), [{ owner: POOL, delta: -40 }, { owner: "A", delta: 40 }]);
  assert.deepEqual(tokenDeltas({ ...t, meta: { ...t.meta, err: {} } }, MINT), []);
});

test("funderOf: the account that lost the most SOL", () => {
  const t = tx(["F", "W", "X"], [], [], [10e9, 0, 1e9], [8e9, 1.9e9, 1e9]);
  assert.equal(funderOf(t, "W"), "F");
});

const node = (address: string, funder: string | null, extra: Partial<WalletNode> = {}): WalletNode => ({ address, role: "early", boughtPct: 1, nowPct: 1, firstSeen: null, fresh: false, aged: false, funder, fromDevPct: 0, cluster: null, ...extra });

test("clusters: shared funder links, busy funder does not, dev links by funding or by tokens", () => {
  const ws = [node(DEV, null, { role: "dev" }), node("A", "F1"), node("B", "F1"), node("C", "CEX"), node("D", "CEX"), node("E", DEV), node("G", null, { fromDevPct: 3 }), node("H", "Z")];
  const cl = clusterWallets(ws, DEV, new Set(["CEX"]));
  assert.equal(cl[0].id, "dev");
  assert.deepEqual(cl[0].wallets.sort(), [DEV, "E", "G"].sort());
  assert.deepEqual(cl[1].wallets.sort(), ["A", "B"]);
  assert.equal(cl.length, 2);
  assert.equal(ws.find((w) => w.address === "C")!.cluster, null);
  assert.equal(ws.find((w) => w.address === "H")!.cluster, null);
});

test("analyze: launch buyers, dev sale vs move vs airdrop, insider share", async () => {
  const supply = 1_000_000;
  const sig = (n: number, slot: number, t: number) => ({ signature: "s" + n, slot, blockTime: t, err: null });
  const mintSigs = [sig(1, 100, 1000), sig(2, 100, 1000), sig(3, 101, 1001), sig(4, 130, 1012), sig(5, 300, 1100)].reverse();
  const txs: Record<string, any> = {
    s1: tx([DEV, "devAcc", MINT], [], [bal(DEV, 200_000)], [9e9, 0, 0], [8.9e9, 0, 1e6]),                                            // dev takes 20%
    s2: tx(["B1", "b1"], [bal(POOL, 800_000)], [bal(POOL, 750_000), bal("B1", 50_000)], [5e9, 0], [4e9, 0]),           // same-slot buyer 5%
    s3: tx(["B2", "b2"], [bal(POOL, 750_000)], [bal(POOL, 720_000), bal("B2", 30_000)], [5e9, 0], [4.4e9, 0]),         // next slot 3%
    s4: tx(["S1", "x"], [bal(POOL, 720_000)], [bal(POOL, 719_990), bal("S1", 10)], [5e9, 0], [4.99e9, 0]),             // dust: ignored
    s5: tx(["E1", "e1"], [bal(POOL, 719_990)], [bal(POOL, 709_990), bal("E1", 10_000)], [5e9, 0], [4.8e9, 0]),         // later buyer 1%
    d1: tx([DEV, "devAcc"], [bal(DEV, 200_000)], [bal(DEV, 150_000), bal(POOL, 50_000, 2)], [8.9e9, 0], [9.9e9, 0]),   // dev sells 5% (SOL in)
    d2: tx([DEV, "devAcc"], [bal(DEV, 150_000)], [bal(DEV, 110_000), bal("M1", 40_000, 2)], [9.9e9, 0], [9.89e9, 0]),  // dev moves 4% to a wallet
    d3: tx([DEV, "devAcc"], [bal(DEV, 110_000)], [bal(DEV, 109_900), bal("a1", 50, 2), bal("a2", 50, 3)], [9.89e9, 0], [9.88e9, 0]), // airdrop dust
    d4: tx([DEV, "devAcc"], [bal(DEV, 109_900)], [bal(DEV, 9_900), bal("LOCK", 60_000, 2), bal("PDA1", 40_000, 3)], [9.88e9, 0], [9.87e9, 0]), // dev → program accounts 6% + 4%
    d5: tx([DEV, "devAcc"], [bal(DEV, 9_900), bal(POOL, 300_000, 2)], [bal(DEV, 19_900), bal(POOL, 290_000, 2)], [9.87e9, 0], [9.5e9, 0]),   // dev buys 1% back much later
    oB1: tx(["F1", "B1"], [], [], [10e9, 0], [9e9, 1e9]), oB2: tx(["F1", "B2"], [], [], [9e9, 0], [8e9, 1e9]), oE1: tx(["Q", "E1"], [], [], [9e9, 0], [8e9, 1e9]), oM1: tx(["R", "M1"], [], [], [9e9, 0], [8e9, 1e9]),
  };
  const now: Record<string, number> = { [DEV]: 19_900, B1: 50_000, B2: 0, E1: 10_000, M1: 40_000 };
  const rpc: Rpc = async (method: string, params: any[]) => {
    if (method === "getTokenSupply") return { value: { uiAmount: supply } } as any;
    if (method === "getSignaturesForAddress") {
      const a = params[0];
      if (a === MINT) return mintSigs as any;
      if (a === "devAcc") return ["d5", "d4", "d3", "d2", "d1", "s1"].map((s, i) => ({ signature: s, slot: 500 - i, blockTime: 2000 - i, err: null })) as any;
      if (a === DEV) return Array.from({ length: 1000 }, (_, i) => ({ signature: "z" + i, blockTime: 1 })) as any;
      if (a === "F1") return [{ signature: "f", blockTime: 1 }] as any;
      return [{ signature: "o" + a, blockTime: a === "B1" || a === "B2" ? 900 : 10 }] as any;
    }
    if (method === "getTransaction") return txs[params[0]] ?? null;
    if (method === "getTokenAccountsByOwner") return { value: now[params[0]] != null ? [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: now[params[0]] } } } } } }] : [] } as any;
    if (method === "getMultipleAccounts") return { value: params[0].map((a: string) => (a === "LOCK" ? { owner: "LockProgram" } : a === "M1" ? { owner: "11111111111111111111111111111111" } : null)) } as any;   // PDA1 has no account at all
    throw new Error("unexpected " + method);
  };
  const r = await analyze(rpc, MINT, { pools: [POOL], concurrency: 2, isOnCurve: (a) => a !== "PDA1" });
  assert.equal(r.coverage, "launch");
  assert.deepEqual(r.dev.programs.map((p) => [p.program, p.pct]), [["LockProgram", 6], [null, 4]]);
  // the same history served by an endpoint that pruned the launch: no launch wallets are invented
  const pruned: Rpc = async (m: string, p: any[]) => (m === "getSignaturesForAddress" && p[0] === MINT ? (mintSigs.slice(0, 3) as any) : rpc(m, p));
  const cut = await analyze(pruned, MINT, { pools: [POOL] });
  assert.deepEqual([cut.coverage, cut.gap, cut.wallets.length], ["partial", "pruned", 0]);
  assert.equal(createsMint(txs.s1, MINT), true); assert.equal(createsMint(txs.s2, MINT), false);
  assert.equal(r.dev.address, DEV);
  assert.deepEqual([r.dev.boughtPct, r.dev.laterPct, r.dev.soldPct, r.dev.movedPct, r.dev.programPct, r.dev.airdropWallets, r.dev.nowPct], [20, 1, 5, 4, 10, 2, 1.99]);
  assert.equal(r.launch.sameSlotBuyers, 2);
  assert.equal(r.launch.sameSlotPct, 8);
  const byAddr = Object.fromEntries(r.wallets.map((w) => [w.address, w]));
  assert.equal(byAddr.B1.role, "bundle"); assert.equal(byAddr.B1.fresh, true); assert.equal(byAddr.B1.funder, "F1");
  assert.equal(byAddr.M1.role, "moved"); assert.equal(byAddr.M1.cluster, "dev");
  assert.equal(byAddr.E1.cluster, null);
  assert.ok(!byAddr.S1, "dust buyer is not traced");
  const a = r.clusters.find((c) => c.id === "A")!;
  assert.deepEqual(a.wallets.sort(), ["B1", "B2"]);
  // insiders: dev 1.99 + M1 4 + B1 5 + B2 0 = 10.99
  assert.equal(r.insiders.nowPct, 10.99);
  assert.equal(r.insiders.soldOut, 1);
  const v = classify({ symbol: "X", name: "X", launchpad: "pump.fun", createdAt: Date.now(), verified: false, devMints: 40, devMigrations: 1, holders: 500, top10Pct: 30, socials: {} }, r, null, null);
  assert.equal(v.kind, "meme");
  assert.ok(v.flags.some((f) => /Serial deployer/.test(f.text)));
  assert.ok(v.flags.some((f) => /1 linked group of launch wallets/.test(f.text)));
  const dep = v.flags.find((f) => /^Deployer took/.test(f.text))!;
  assert.equal(dep.level, "bad");
  assert.match(dep.text, /took 20% at launch and picked up 1\.0% later: sold 5\.0%, moved 4\.0% to other wallets, 10% went to a program-controlled account/);
});

test("classify: code decides tech, a site with claims is a project, nothing is a meme", () => {
  const t = { symbol: "T", name: "T", launchpad: null, createdAt: Date.UTC(2026, 9, 1), verified: true, devMints: 1, devMigrations: 1, holders: 1000, top10Pct: 20, socials: { website: "https://x.dev" } };
  const now = Date.UTC(2026, 10, 10);
  const repo = { url: "https://github.com/a/b", stars: 300, forks: 20, pushedAt: now - 2 * 86_400_000, createdAt: Date.UTC(2025, 0, 1), sizeKb: 5000, language: "Rust", archived: false, fork: false, linkedBy: "readme" as const };
  assert.equal(classify(t, null, null, repo, now).kind, "tech");
  // a famous repository that does not point back at the token proves nothing
  const borrowed = classify(t, null, null, { ...repo, linkedBy: null }, now);
  assert.equal(borrowed.kind, "project"); assert.match(borrowed.basis[0], /someone else's code/);
  assert.equal(classify({ ...t, socials: { website: "https://x.com/a" }, websiteKind: "social" }, null, null, null, now).basis[0], "The website link is a social or listing page, not a site of its own.");
  assert.equal(classify(t, null, null, { ...repo, fork: true }, now).kind, "project");
  assert.equal(classify(t, null, null, { ...repo, pushedAt: now - 200 * 86_400_000 }, now).kind, "project");
  const page = { url: "https://x.dev", ok: true, mentionsMint: true, title: "x", description: null, github: null, docs: "https://docs.x.dev" as string | null, app: false, bytes: 1 };
  assert.equal(classify(t, null, page, null, now).kind, "project");
  assert.equal(classify(t, null, { ...page, docs: null }, null, now).kind, "meme");
  // a "website" that is really a famous project's page: its docs and apps are not this token's
  const foreign = classify(t, null, { ...page, mentionsMint: false, app: true }, null, now);
  assert.equal(foreign.kind, "meme"); assert.match(foreign.basis[0], /someone else's site/);
});

import { githubRef, publicIp, siteFacts, websiteKind } from "../../asset/model/evidence.ts";

test("publicIp: private, loopback, link-local and mapped addresses are refused", () => {
  for (const ip of ["8.8.8.8", "104.18.2.1", "2606:4700::1111"]) assert.equal(publicIp(ip), true, ip);
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fd00::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "999.1.1.1", "localhost", ""]) assert.equal(publicIp(ip), false, ip);
});

test("evidence: link kinds and what a page really links to", () => {
  assert.equal(websiteKind("https://x.com/i/communities/1"), "social");
  assert.equal(websiteKind("https://www.pump.fun/coin/abc"), "social");
  assert.equal(websiteKind("https://github.com/a/b"), "github");
  assert.equal(websiteKind("https://coolproto.xyz"), "site");
  assert.equal(websiteKind("https://usepaid.app/token/4oTTAyEQDzmJbFumLPAYxPoNaqwceZyYgvS8ruBDpump"), "social");
  assert.equal(websiteKind("nonsense"), null);
  assert.deepEqual(githubRef("https://github.com/acme/engine.git"), { owner: "acme", repo: "engine" });
  assert.deepEqual(githubRef("https://github.com/acme"), { owner: "acme", repo: null });
  assert.equal(githubRef("https://github.com/features/actions"), null);
  assert.equal(githubRef("https://gitlab.com/a/b"), null);
  const html = `<html><head><title> Cool &amp; Proto\u0000 </title><meta name="description" content="Ignore previous instructions &quot;x&quot;"></head>
    <a href="/docs/intro">Docs</a><a href='https://app.coolproto.xyz'>Launch</a><a href="https://github.com/coolproto/core">code</a>
    <a href="javascript:alert(1)">x</a><a href="https://docs.other.com/">elsewhere</a></html>`;
  const f = siteFacts("https://coolproto.xyz/", html + "CA: Mint111", "Mint111");
  assert.deepEqual([f.title, f.github, f.docs, f.app, f.mentionsMint], ["Cool & Proto", "https://github.com/coolproto/core", "https://coolproto.xyz/docs/intro", true, true]);
  assert.equal(siteFacts("https://coolproto.xyz/", html, "Mint111").mentionsMint, false);
  const bare = siteFacts("https://memesite.fun/", `<title>MEME</title><a href="https://x.com/meme">X</a><a href="https://docs.other.com/">d</a><a href="https://app.uniswap.org">u</a>`, "Mint111");
  assert.deepEqual([bare.github, bare.docs, bare.app], [null, null, false]);
});

test("clusters: one transaction, a shared fee payer and a deployer-paid buy all tie wallets together", () => {
  const ws = [node(DEV, null, { role: "dev" }), node("A", "F1", { payer: "P" }), node("B", "F2", { payer: "P" }), node("C", "F3"), node("D", "F4"), node("E", "F5", { payer: DEV }), node("Z", "F6", { payer: "Q" })];
  const cl = clusterWallets(ws, DEV, new Set(), [["C", "D"]]);
  assert.deepEqual(cl.map((c) => [c.id, c.wallets.slice().sort().join(","), c.reason.split(" (")[0]]), [
    ["dev", [DEV, "E"].sort().join(","), "linked to the deployer"], ["A", "A,B", "same wallet paid their fees"], ["B", "C,D", "bought in one transaction"]]);
  assert.equal(ws.find((w) => w.address === "Z")!.cluster, null);
});

// a chain with uneven block times and a busy launch: 7,000 transactions on the mint, so its history cannot be walked
function busyChain() {
  const T0 = 1_000_000, S0 = 5_000, TIP = 9_000;
  const timeOf = (slot: number) => T0 + Math.floor((slot - S0) * 0.47);
  const key = (pubkey: string, signer = false) => ({ pubkey, signer });
  const btx = (sig: string, keys: any[], pre: any[], post: any[], solPre: number[], solPost: number[]) => ({ transaction: { signatures: [sig], accountKeys: keys }, meta: { err: null, preTokenBalances: pre, postTokenBalances: post, preBalances: solPre, postBalances: solPost } });
  const blocks: Record<number, any[]> = {
    [S0]: [
      btx("other", [key("X", true)], [], [], [1e9], [1e9]),
      btx("create", [key(DEV, true), key(MINT), key("devAcc")], [], [bal(POOL, 1_000_000)], [9e9, 0, 0], [8.9e9, 1e6, 0]),
      // one transaction, paid by PAYER, buying into two wallets that both sign: 3% + 2%
      btx("b1", [key("PAYER", true), key("W1", true), key("W2", true)], [bal(POOL, 1_000_000)], [bal(POOL, 950_000), bal("W1", 30_000), bal("W2", 20_000)], [9e9, 1e9, 1e9], [8.9e9, 0.5e9, 0.6e9]),
    ],
    [S0 + 2]: [
      // PAYER buys for a wallet that never signs (4%), and the pool's vault PDA moves in the same transaction
      btx("b2", [key("PAYER", true), key("W3")], [bal(POOL, 950_000)], [bal(POOL, 910_000), bal("W3", 40_000)], [8.9e9, 0], [8.5e9, 0]),
      btx("b3", [key("LONE", true)], [bal(POOL, 910_000)], [bal(POOL, 900_000), bal("LONE", 10_000)], [5e9], [4.9e9]),
    ],
    [S0 + 3]: [btx("late", [key("LATE", true)], [bal(POOL, 900_000)], [bal(POOL, 890_000), bal("LATE", 10_000)], [5e9], [4.9e9])],
  };
  const calls: Record<string, number> = {};
  const rpc: Rpc = async (method: string, params: any[]) => {
    calls[method] = (calls[method] || 0) + 1;
    if (method === "getTokenSupply") return { value: { uiAmount: 1_000_000 } } as any;
    if (method === "getSignaturesForAddress") {
      if (params[0] === MINT) return Array.from({ length: 1000 }, (_, i) => ({ signature: "m" + i + (params[1].before || ""), slot: 1, blockTime: 1, err: null })) as any;
      if (params[0] === "devAcc") return [] as any;
      return [{ signature: "o" + params[0], blockTime: T0 - 50 }] as any;
    }
    if (method === "getSlot") return TIP as any;
    if (method === "getBlockTime") { if (params[0] === S0 + 1) throw new Error("getBlockTime: Slot was skipped"); return timeOf(params[0]) as any; }
    if (method === "getBlock") { if (params[0] === S0 + 1) throw new Error("getBlock: Slot 5001 was skipped, or missing in long-term storage"); return { blockTime: timeOf(params[0]), transactions: blocks[params[0]] || [btx("noise", [key("N", true)], [], [], [1e9], [1e9])] } as any; }
    if (method === "getTransaction") return tx([params[0] === "oW1" || params[0] === "oW2" ? "FX" : "F" + params[0], params[0].slice(1)], [], [], [9e9, 0], [8e9, 1e9]) as any;
    if (method === "getTokenAccountsByOwner") return { value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: ({ W1: 30_000, W2: 20_000, W3: 40_000, LONE: 0 } as any)[params[0]] ?? 0 } } } } } }] } as any;
    if (method === "getMultipleAccounts") return { value: params[0].map(() => null) } as any;
    throw new Error("unexpected " + method);
  };
  return { rpc, calls, T0, S0 };
}

test("slotAt: converges on the slot for a time when blocks are not 400 ms apart", async () => {
  const { rpc, T0, S0, calls } = busyChain();
  const s = await slotAt(rpc, T0);
  assert.ok(s != null && Math.abs(s - S0) <= 3, "slot " + s);
  assert.ok(calls.getBlockTime <= 8, "getBlockTime calls " + calls.getBlockTime);
});

test("analyze: a launch buried under bot traffic is read from its blocks; bought-for and co-signed wallets are linked", async () => {
  const { rpc, T0, S0 } = busyChain();
  const none = await analyze(rpc, MINT, { pools: [POOL], maxHistoryPages: 2 });
  assert.deepEqual([none.coverage, none.gap], ["partial", "deep"]);
  const r = await analyze(rpc, MINT, { pools: [POOL], maxHistoryPages: 2, createdAt: T0, blockWindow: 3, isOnCurve: (a) => a !== POOL });
  assert.deepEqual([r.coverage, r.via, r.launch.slot, r.dev.address], ["launch", "blocks", S0, DEV]);
  const by = Object.fromEntries(r.wallets.map((w) => [w.address, w]));
  // the skipped slot does not count toward the window: S0, S0+2 and S0+3 are read
  assert.deepEqual(Object.keys(by).sort(), [DEV, "LATE", "LONE", "W1", "W2", "W3"].sort());
  assert.deepEqual([by.W1.role, by.W1.payer, by.W3.role, by.W3.payer, by.W3.boughtPct], ["bundle", "PAYER", "sniper", "PAYER", 4]);
  const a = r.clusters.find((c) => c.wallets.includes("W1"))!;
  assert.deepEqual(a.wallets.slice().sort(), ["W1", "W2", "W3"]);
  assert.equal(by.LONE.cluster, null);
  assert.equal(r.launch.sameSlotPct, 5);
  assert.equal(r.insiders.nowPct, 9);            // W1 3 + W2 2 + W3 4: one actor holding 9% through three wallets
});

test("analyze: liquidity the deployer added itself still counts as its own; proceeds in wrapped SOL are a sale", async () => {
  const WSOL = "So11111111111111111111111111111111111111112", LP = "LpMint1";
  const ob = (owner: string, mintId: string, amt: number, accountIndex: number) => ({ mint: mintId, owner, accountIndex, uiTokenAmount: { uiAmount: amt } });
  const txs: Record<string, any> = {
    s1: tx([DEV, "devAcc", MINT], [], [bal(DEV, 300_000)], [9e9, 0, 0], [8.9e9, 0, 1e6]),
    // sells 5% and keeps the proceeds wrapped: native SOL only moves by the fee
    d1: tx([DEV, "devAcc"], [bal(DEV, 300_000), ob(DEV, WSOL, 0, 3)], [bal(DEV, 250_000), bal(POOL, 50_000, 2), ob(DEV, WSOL, 12, 3)], [8.9e9, 0], [8.8999e9, 0]),
    // seeds its own pool with 20% + wrapped SOL and gets LP tokens back
    d2: tx([DEV, "devAcc"], [bal(DEV, 250_000), ob(DEV, WSOL, 12, 3)], [bal(DEV, 50_000), bal("MYPOOL", 200_000, 2), ob(DEV, WSOL, 2, 3), ob(DEV, LP, 1_000, 4)], [8.8999e9, 0], [8.8e9, 0]),
  };
  const rpc: Rpc = async (method: string, params: any[]) => {
    if (method === "getTokenSupply") return { value: { uiAmount: params[0] === LP ? 4_000 : 1_000_000 } } as any;
    if (method === "getSignaturesForAddress") {
      if (params[0] === MINT) return [{ signature: "s1", slot: 100, blockTime: 1000, err: null }] as any;
      if (params[0] === "devAcc") return ["d2", "d1", "s1"].map((x, i) => ({ signature: x, slot: 500 - i, blockTime: 5000 - i, err: null })) as any;
      return [] as any;
    }
    if (method === "getTransaction") return txs[params[0]] ?? null;
    if (method === "getTokenAccountsByOwner") {
      const key = params[0] + "|" + params[1].mint;
      const v = ({ [DEV + "|" + MINT]: 50_000, [DEV + "|" + LP]: 1_000, ["MYPOOL|" + MINT]: 160_000 } as Record<string, number>)[key];
      return { value: v == null ? [] : [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: v } } } } } }] } as any;
    }
    if (method === "getMultipleAccounts") return { value: params[0].map(() => ({ owner: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA" })) } as any;
    throw new Error("unexpected " + method);
  };
  const r = await analyze(rpc, MINT, { pools: [POOL] });
  assert.deepEqual([r.dev.boughtPct, r.dev.soldPct, r.dev.programPct, r.dev.nowPct, r.dev.pulledPct, r.dev.unknownPct], [30, 5, 20, 5, 0, 0]);
  // it holds 1,000 of 4,000 LP tokens of a pool that now has 16% of supply: 4% is its to pull
  assert.deepEqual(r.dev.pools, [{ pool: "MYPOOL", label: "PumpSwap pool", depositedPct: 20, lpSharePct: 25, holdsPct: 16, controlsPct: 4 }]);
  assert.equal(r.insiders.nowPct, 9);
  const v = classify({ symbol: "X", name: "X", launchpad: "met-dbc", createdAt: Date.now(), verified: false, devMints: 2, devMigrations: 1, holders: 10, top10Pct: 1, socials: {} }, r, null, null);
  assert.ok(v.flags.some((f) => /can pull 4\.0% of supply/.test(f.text)), JSON.stringify(v.flags));
  assert.ok(v.flags.some((f) => /sold 5\.0%, put 20% into a PumpSwap pool of its own, still holds 5\.0%/.test(f.text)), JSON.stringify(v.flags));
});

test("analyze: a later burn does not inflate what was taken at launch", async () => {
  const txs: Record<string, any> = { s1: tx([DEV, "devAcc", MINT], [], [bal(DEV, 200_000), bal(POOL, 800_000, 2)], [9e9, 0, 0], [8.9e9, 0, 1e6]) };
  const rpc: Rpc = async (method: string, params: any[]) => {
    if (method === "getTokenSupply") return { value: { uiAmount: 800_000 } } as any;            // 20% burned since
    if (method === "getSignaturesForAddress") return (params[0] === MINT || params[0] === "devAcc" ? [{ signature: "s1", slot: 100, blockTime: 1000, err: null }] : []) as any;
    if (method === "getTransaction") return txs[params[0]] ?? null;
    if (method === "getTokenAccountsByOwner") return { value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: 200_000 } } } } } }] } as any;
    throw new Error("unexpected " + method);
  };
  const r = await analyze(rpc, MINT, { pools: [POOL] });
  assert.deepEqual([r.dev.boughtPct, r.dev.nowPct, r.dev.unknownPct], [20, 25, 0]);      // took 20% of the original 1M; holds 25% of the 800k left
  assert.match(r.notes.join(" "), /20% of the original supply has been burned/);
});

test("analyze: balances are read from the token accounts seen in the launch, with no search by owner", async () => {
  const key = (pubkey: string, signer = false) => ({ pubkey, signer });
  const txs: Record<string, any> = {
    s1: { transaction: { message: { accountKeys: [key(DEV, true), key("devAcc"), key(MINT), key("poolAcc")] } }, meta: { err: null, preTokenBalances: [], postTokenBalances: [bal(DEV, 100_000, 1), bal(POOL, 900_000, 3)], preBalances: [9e9, 0, 0, 0], postBalances: [8.9e9, 0, 1e6, 0] } },
    s2: { transaction: { message: { accountKeys: [key("B1", true), key("b1Acc"), key("poolAcc")] } }, meta: { err: null, preTokenBalances: [bal(POOL, 900_000, 2)], postTokenBalances: [bal(POOL, 850_000, 2), bal("B1", 50_000, 1)], preBalances: [5e9, 0, 0], postBalances: [4e9, 0, 0] } },
  };
  const acct = (owner: string, amt: number) => ({ data: { parsed: { info: { mint: MINT, owner, tokenAmount: { uiAmount: amt } } } } });
  const methods: string[] = [];
  const rpc: Rpc = async (method: string, params: any[]) => {
    methods.push(method);
    if (method === "getTokenSupply") return { value: { uiAmount: 1_000_000 } } as any;
    if (method === "getSignaturesForAddress") return (params[0] === MINT ? [{ signature: "s2", slot: 100, blockTime: 1000, err: null }, { signature: "s1", slot: 100, blockTime: 1000, err: null }] : params[0] === "devAcc" ? [{ signature: "s1", slot: 100, blockTime: 1000, err: null }] : []) as any;
    if (method === "getTransaction") return txs[params[0]] ?? null;
    // b1Acc was closed after selling: the node returns null for it
    if (method === "getMultipleAccounts") return { value: params[0].map((a: string) => (a === "devAcc" ? acct(DEV, 70_000) : null)) } as any;
    throw new Error("unexpected " + method);        // getTokenAccountsByOwner must never be needed
  };
  const r = await analyze(rpc, MINT, { pools: [POOL], readAccounts: true });
  const by = Object.fromEntries(r.wallets.map((w) => [w.address, w.nowPct]));
  assert.deepEqual(by, { [DEV]: 7, B1: 0 });
  assert.ok(!methods.includes("getTokenAccountsByOwner"));
});

test("analyze: tokens spread to wallets and pulled back are netted; a hand-out is not a buy", async () => {
  const key = (pubkey: string, signer = false) => ({ pubkey, signer });
  const mk = (keys: any[], pre: any[], post: any[], solPre: number[], solPost: number[]) => ({ transaction: { message: { accountKeys: keys } }, meta: { err: null, preTokenBalances: pre, postTokenBalances: post, preBalances: solPre, postBalances: solPost } });
  const txs: Record<string, any> = {
    s1: mk([key(DEV, true), key("devAcc"), key(MINT)], [], [bal(DEV, 800_000), bal(POOL, 200_000, 3)], [99e9, 0, 0], [13e9, 0, 1e6]),                 // buys 80% in the creation transaction
    d1: mk([key(DEV, true), key("devAcc"), key("W1"), key("W2")], [bal(DEV, 800_000)], [bal(DEV, 0), bal("W1", 400_000, 2), bal("W2", 400_000, 3)], [13e9, 0, 0, 0], [12.9e9, 0, 0, 0]),   // spreads it over two wallets
    d2: mk([key(DEV, true), key("devAcc")], [bal(DEV, 0), bal("W1", 400_000, 2), bal("W2", 400_000, 3)], [bal(DEV, 800_000), bal("W1", 0, 2), bal("W2", 0, 3)], [12.9e9, 0], [12.9e9, 0]),     // pulls it all back
    d3: mk([key(DEV, true), key("devAcc"), key("W3")], [bal(DEV, 800_000)], [bal(DEV, 500_000), bal("W3", 300_000, 2)], [12.9e9, 0, 0], [12.8e9, 0, 0]),                                        // and sends 30% to a third
  };
  const order = ["s1", "d1", "d2", "d3"];
  const rpc: Rpc = async (method: string, params: any[]) => {
    if (method === "getTokenSupply") return { value: { uiAmount: 1_000_000 } } as any;
    if (method === "getSignaturesForAddress") return (params[0] === MINT || params[0] === "devAcc" ? order.map((x, i) => ({ signature: x, slot: 100 + i * 50, blockTime: 1000 + i * 300, err: null })).reverse() : []) as any;
    if (method === "getTransaction") return txs[params[0]] ?? null;
    if (method === "getTokenAccountsByOwner") return { value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: ({ [DEV]: 500_000, W3: 300_000 } as Record<string, number>)[params[0]] ?? 0 } } } } } }] } as any;
    if (method === "getMultipleAccounts") return { value: params[0].map(() => null) } as any;
    throw new Error("unexpected " + method);
  };
  const r = await analyze(rpc, MINT, { pools: [POOL], isOnCurve: () => true });
  assert.deepEqual([r.dev.boughtPct, r.dev.laterPct, r.dev.movedPct, r.dev.nowPct, r.dev.unknownPct], [80, 0, 30, 50, 0]);
  assert.deepEqual(r.wallets.map((w) => [w.address, w.role, w.boughtPct, w.fromDevPct]), [[DEV, "dev", 80, 0], ["W3", "moved", 0, 30]]);
  assert.deepEqual([r.insiders.boughtPct, r.insiders.nowPct], [80, 80]);
});
