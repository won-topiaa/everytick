/**
 * Token intel: who launched it, who got in at the launch, how those wallets are connected, and how much of
 * the supply they still hold. Everything here is computed from chain data (the token's first transactions,
 * each early wallet's own first transaction and its balance now) — no labels from third parties, no guesses.
 *
 * The network side is injected (`Rpc`), so the same code runs on the server, in tests with fixtures, and in
 * the probe script against any endpoint.
 */
export type Rpc = <T = any>(method: string, params: unknown[]) => Promise<T>;

export interface EarlyBuy { wallet: string; slot: number; time: number | null; tokens: number; sol: number; sig: string; tipped: boolean; payer: string | null }
export interface WalletNode {
  address: string;
  role: "dev" | "moved" | "bundle" | "sniper" | "early";   // moved: received tokens straight from the deployer
  boughtPct: number;          // share of supply bought in the launch window
  nowPct: number | null;      // share of supply held right now (null: could not be read)
  firstSeen: number | null;   // unix time of the wallet's first transaction (null: older than we can see)
  fresh: boolean;             // created within a day before the launch
  aged: boolean;              // 1000+ transactions: an established wallet
  funder: string | null;      // who paid for the wallet's first transaction
  payer?: string | null;      // who paid the fee of its launch buy, when that was another wallet
  fromDevPct: number;         // share of supply the deployer sent to this wallet
  cluster: string | null;     // cluster id when linked to other launch wallets
}
export interface Cluster { id: string; reason: string; funder: string | null; wallets: string[]; boughtPct: number; nowPct: number }
export interface Intel {
  mint: string;
  at: number;
  coverage: "launch" | "partial" | "none";  // launch: the token's first transactions were read; partial: they could not be reached
  gap?: "deep" | "pruned";    // why partial: too many transactions to walk back, or the endpoint no longer keeps the launch
  txCount: number;
  /** the deployer: what it took at launch, what it holds now, and where the rest went */
  dev: {
    address: string | null; nowPct: number | null;
    boughtPct: number;        // taken in the first minute
    laterPct: number;         // acquired after that (bought back, or sent to it)
    pulledPct: number;        // taken back out of a pool it had seeded
    soldPct: number;          // sold for SOL
    movedPct: number;         // sent to other wallets in meaningful size
    programPct: number;       // sent to program-controlled accounts (pool, locker, vault): nobody can sell from them at will
    programs: { program: string | null; label: string; pct: number }[];   // … and which programs those are
    /** liquidity the deployer added itself: it got LP tokens back, and whoever holds those can pull the pool */
    pools: { pool: string; label: string; depositedPct: number; lpSharePct: number | null; holdsPct: number | null; controlsPct: number | null }[];
    poolPct: number;          // share of supply the deployer can pull out of those pools right now
    airdropPct: number;       // sprayed in dust-sized pieces …
    airdropWallets: number;   // … to this many wallets (inflates the holder count)
    unknownPct: number;       // left the deployer in transfers that were not read
  };
  via?: "history" | "blocks";  // how the launch was reached: the mint's own history, or the blocks around its creation time
  launch: { slot: number | null; time: number | null; windowSec: number; sameSlotBuyers: number; sameSlotPct: number; firstMinuteBuyers: number; firstMinutePct: number; tipped: number };
  wallets: WalletNode[];
  clusters: Cluster[];
  insiders: { nowPct: number; boughtPct: number; wallets: number; soldOut: number; parts: { label: string; pct: number; wallets: number }[] };
  notes: string[];
}

const SYSTEM = "11111111111111111111111111111111";
/** what a sale pays out in when it is not native SOL */
const QUOTES = new Set(["So11111111111111111111111111111111111111112", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]);
/** Per-mint change of one owner's balances in a transaction, for every mint except `not`. */
function otherDeltas(tx: any, owner: string, not: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const b of tx?.meta?.postTokenBalances || []) if (b?.owner === owner && b.mint !== not) m.set(b.mint, (m.get(b.mint) || 0) + Number(b.uiTokenAmount?.uiAmount || 0));
  for (const b of tx?.meta?.preTokenBalances || []) if (b?.owner === owner && b.mint !== not) m.set(b.mint, (m.get(b.mint) || 0) - Number(b.uiTokenAmount?.uiAmount || 0));
  return m;
}
/** Programs a deployer's allocation commonly ends up in. Anything else is shown by its address. */
export const PROGRAMS: Record<string, string> = {
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": "pump.fun curve",
  "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA": "PumpSwap pool",
  "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj": "Raydium LaunchLab",
  "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN": "Meteora bonding curve",
};
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
/** every transaction version the cluster can produce (v0 lookup tables, v1 and later) */
const TX = { encoding: "jsonParsed", maxSupportedTransactionVersion: 255, commitment: "confirmed" };
/** below this share of supply a launch "buy" is dust (bots park a few tokens in thousands of mints) */
const DUST_PCT = 0.02;

/** Per-owner change of this mint's balance in one transaction, plus SOL spent by the fee payer. */
export function tokenDeltas(tx: any, mint: string): { owner: string; delta: number }[] {
  const meta = tx?.meta;
  if (!meta || meta.err) return [];
  const sum = (list: any[]) => {
    const m = new Map<string, number>();
    for (const b of list || []) if (b?.mint === mint && b.owner) m.set(b.owner, (m.get(b.owner) || 0) + Number(b.uiTokenAmount?.uiAmount || 0));
    return m;
  };
  const pre = sum(meta.preTokenBalances), post = sum(meta.postTokenBalances);
  const out: { owner: string; delta: number }[] = [];
  for (const owner of new Set([...pre.keys(), ...post.keys()])) {
    const delta = (post.get(owner) || 0) - (pre.get(owner) || 0);
    if (Math.abs(delta) > 1e-9) out.push({ owner, delta });
  }
  return out;
}
// getTransaction puts the keys under message; getBlock at "accounts" detail puts them on the transaction itself
const keysOf = (tx: any): string[] => (tx?.transaction?.message?.accountKeys || tx?.transaction?.accountKeys || []).map((k: any) => (typeof k === "string" ? k : k?.pubkey)).filter(Boolean);
export const feePayer = (tx: any): string | null => keysOf(tx)[0] || null;
/** Every account that signed (the fee payer first). Fixtures and raw messages without flags fall back to the fee payer. */
export function signersOf(tx: any): string[] {
  const raw: any[] = tx?.transaction?.message?.accountKeys || tx?.transaction?.accountKeys || [];
  const flagged = raw.filter((k) => k && typeof k !== "string" && k.signer).map((k) => k.pubkey as string);
  return flagged.length ? flagged : keysOf(tx).slice(0, 1);
}

/** Who paid for a wallet's first transaction: the account whose SOL balance dropped the most in it. */
export function funderOf(tx: any, wallet: string): string | null {
  const keys = keysOf(tx), pre = tx?.meta?.preBalances || [], post = tx?.meta?.postBalances || [];
  let best: string | null = null, drop = 0;
  keys.forEach((k, i) => { const d = (pre[i] || 0) - (post[i] || 0); if (k !== wallet && d > drop) { drop = d; best = k; } });
  return best && best !== SYSTEM ? best : null;
}

/**
 * Link launch wallets into clusters. Two wallets belong together when one funded the other, when the dev
 * funded them, or when the same wallet funded both — unless that funder is a busy wallet (an exchange or a
 * bridge pays for thousands of unrelated wallets, so a shared busy funder proves nothing).
 */
/** True when this transaction brought the mint into existence (account funded from zero, or an initializeMint for it). */
export function createsMint(tx: any, mint: string): boolean {
  const i = keysOf(tx).indexOf(mint);
  if (i >= 0 && Number(tx?.meta?.preBalances?.[i] || 0) === 0 && Number(tx?.meta?.postBalances?.[i] || 0) > 0) return true;
  const all = [...(tx?.transaction?.message?.instructions || []), ...(tx?.meta?.innerInstructions || []).flatMap((x: any) => x.instructions || [])];
  return all.some((ix: any) => /^initializeMint/.test(ix?.parsed?.type || "") && ix.parsed.info?.mint === mint);
}

export function clusterWallets(wallets: WalletNode[], dev: string | null, busyFunders: Set<string>, together: string[][] = []): Cluster[] {
  const parent = new Map<string, string>();
  const find = (a: string): string => { let p = parent.get(a) ?? a; if (p !== a) { p = find(p); parent.set(a, p); } return p; };
  const join = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const set = new Set(wallets.map((w) => w.address));
  const byFunder = new Map<string, string[]>(), byPayer = new Map<string, string[]>();
  const why = new Map<string, Set<string>>();     // wallet → the kinds of link that tied it to others
  const mark = (reason: string, ...list: string[]) => { for (const a of list) why.set(a, (why.get(a) || new Set()).add(reason)); };
  // wallets that bought inside one transaction are one actor
  for (const group of together) { const g = group.filter((a) => set.has(a)); for (const a of g.slice(1)) join(g[0], a); if (g.length > 1) mark("bought in one transaction", ...g); }
  for (const w of wallets) {
    if (dev && w.fromDevPct > 0 && w.address !== dev) join(w.address, dev);
    // somebody else paid for this wallet's launch buy
    if (w.payer && w.payer !== w.address) {
      if (w.payer === dev || set.has(w.payer)) { join(w.address, w.payer); mark("paid for by another launch wallet", w.address); }
      else byPayer.set(w.payer, [...(byPayer.get(w.payer) || []), w.address]);
    }
    if (!w.funder) continue;
    if (w.funder === dev || set.has(w.funder)) { join(w.address, w.funder === dev && dev ? dev : w.funder); continue; }
    if (busyFunders.has(w.funder)) continue;
    byFunder.set(w.funder, [...(byFunder.get(w.funder) || []), w.address]);
  }
  for (const list of byFunder.values()) if (list.length > 1) { for (const a of list.slice(1)) join(list[0], a); mark("funded by the same wallet", ...list); }
  for (const list of byPayer.values()) if (list.length > 1) { for (const a of list.slice(1)) join(list[0], a); mark("same wallet paid their fees", ...list); }
  const groups = new Map<string, WalletNode[]>();
  for (const w of wallets) { const r = find(w.address); groups.set(r, [...(groups.get(r) || []), w]); }
  const out: Cluster[] = [];
  let n = 0;
  for (const members of groups.values()) {
    const withDev = !!dev && members.some((m) => m.address === dev || m.funder === dev || m.payer === dev || m.fromDevPct > 0);
    if (members.length < 2 && !withDev) continue;
    if (members.length < 2 && members[0].address === dev) continue;
    const funders = [...new Set(members.map((m) => m.funder).filter((f): f is string => !!f && !busyFunders.has(f)))];
    const id = withDev ? "dev" : String.fromCharCode(65 + n++);
    for (const m of members) m.cluster = id;
    out.push({
      id, funder: withDev ? dev : funders.length === 1 ? funders[0] : null,
      reason: withDev ? "linked to the deployer (funded by it, paid for by it, or holding tokens it sent)" : [...new Set(members.flatMap((m) => [...(why.get(m.address) || [])]))].join(" · ") || "funded by each other",
      wallets: members.map((m) => m.address),
      boughtPct: round(members.reduce((s, m) => s + m.boughtPct, 0)), nowPct: round(members.reduce((s, m) => s + (m.nowPct || 0), 0)),
    });
  }
  return out.sort((a, b) => (a.id === "dev" ? -1 : b.id === "dev" ? 1 : b.nowPct - a.nowPct));
}

export interface AnalyzeOptions {
  dev?: string | null;            // deployer if already known
  pools?: string[];               // pool / curve accounts to ignore as holders
  tipAccounts?: Set<string>;      // block-builder tip accounts (a tipped launch buy was paying to be first)
  maxHistoryPages?: number;       // pages of 1000 signatures walked back to find the launch (default 4)
  createdAt?: number | null;      // unix seconds the token was created, if known: lets the launch be read straight from its blocks
  blockWindow?: number;           // blocks read from the creation block on when the launch is found that way (default 3)
  launchTxs?: number;             // first transactions parsed (default 60)
  maxWallets?: number;            // launch wallets traced (default 24)
  devTxs?: number;                // transactions of the deployer's token account followed (default 160)
  /** read balances from the token accounts seen in the transactions instead of searching by owner — works on a node without the owner index */
  readAccounts?: boolean;
  isOnCurve?: (address: string) => boolean;   // an address off the ed25519 curve has no private key: a program controls it
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
  onPhase?: (fraction: number) => void;       // coarse progress before wallet tracing starts
}

async function pool<T, R>(items: T[], n: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { for (;;) { const i = next++; if (i >= items.length) return; out[i] = await fn(items[i], i); } }));
  return out;
}

type Sig = { signature: string; slot: number; blockTime: number | null; err: unknown };
const BLOCK = { encoding: "jsonParsed", transactionDetails: "accounts", rewards: false, maxSupportedTransactionVersion: 255, commitment: "confirmed" };

/** The slot whose block time is `t` (within a second). Block times are not evenly spaced, so the rate is measured, not assumed. */
export async function slotAt(rpc: Rpc, t: number): Promise<number | null> {
  const at = async (s: number) => {
    for (let i = 0; i < 5; i++) { try { const v = await rpc<number | null>("getBlockTime", [s + i]); if (v != null) return { slot: s + i, time: v }; } catch { /* skipped slot: try the next */ } }
    return null;
  };
  const tip = await rpc<number>("getSlot", [{ commitment: "confirmed" }]);
  let a = await at(tip - 8);
  if (!a) return null;
  if (t >= a.time) return a.slot;
  let b = await at(Math.max(1, Math.round(a.slot - (a.time - t) / 0.4)));
  for (let i = 0; i < 10 && b; i++) {
    if (Math.abs(b.time - t) <= 1) return b.slot;
    let rate = (a.time - b.time) / (a.slot - b.slot);
    if (!(rate > 0.2 && rate < 2)) rate = 0.4;
    const next = Math.max(1, Math.round(b.slot - (b.time - t) / rate));
    if (next === b.slot) return b.slot;
    a = b; b = await at(next);
  }
  return b ? b.slot : null;
}

/**
 * The launch read from blocks: find the block that created the mint (near `createdAt`), then take every
 * transaction touching the mint in it and the blocks right after. "gone" when the endpoint has pruned them.
 */
async function launchBlocks(rpc: Rpc, mint: string, createdAt: number, window: number): Promise<{ first: Sig[]; txs: any[] } | "gone" | null> {
  const block = async (slot: number): Promise<any | null | "gone"> => {
    try { return await rpc<any>("getBlock", [slot, BLOCK]); }
    catch (e) {
      const m = String((e as Error).message);
      if (/skipped/i.test(m)) return null;
      if (/not available|cleaned up|first available|does not exist/i.test(m)) return "gone";
      throw e;
    }
  };
  const est = await slotAt(rpc, createdAt).catch(() => null);
  if (est == null) return "gone";
  let start = est - 4;
  for (let attempt = 0; attempt < 3; attempt++) {
    const first: Sig[] = [], txs: any[] = [];
    let found = false, taken = 0, early = false;
    for (let s = start; s <= start + 18 && taken < window; s++) {
      const b = await block(s);
      if (b === "gone") return "gone";
      if (!b) continue;
      // a swap does not always list the mint among its accounts, but its token balances always name it
      const touches = (x: any) => keysOf(x).includes(mint) || [...(x.meta?.preTokenBalances || []), ...(x.meta?.postTokenBalances || [])].some((t: any) => t?.mint === mint);
      const mine = (b.transactions || []).filter((x: any) => !x?.meta?.err && touches(x));
      if (!found) {
        const i = mine.findIndex((x: any) => createsMint(x, mint));
        if (i < 0) { if (mine.length) { early = true; break; } continue; }      // already trading here: it was created earlier
        found = true; mine.splice(0, i);
      }
      for (const x of mine) { first.push({ signature: x.transaction?.signatures?.[0] || "", slot: s, blockTime: b.blockTime ?? null, err: null }); txs.push(x); }
      taken++;
    }
    if (found) return { first, txs };
    if (!early) return null;
    start -= 12;
  }
  return null;
}

export async function analyze(rpc: Rpc, mint: string, opt: AnalyzeOptions = {}): Promise<Intel> {
  const notes: string[] = [];
  const conc = opt.concurrency || 4;
  const empty = (coverage: Intel["coverage"], txCount = 0): Intel => ({
    mint, at: Date.now(), coverage, txCount, dev: { address: opt.dev || null, nowPct: null, boughtPct: 0, laterPct: 0, pulledPct: 0, soldPct: 0, movedPct: 0, programPct: 0, programs: [], pools: [], poolPct: 0, airdropPct: 0, airdropWallets: 0, unknownPct: 0 },
    launch: { slot: null, time: null, windowSec: 0, sameSlotBuyers: 0, sameSlotPct: 0, firstMinuteBuyers: 0, firstMinutePct: 0, tipped: 0 },
    wallets: [], clusters: [], insiders: { nowPct: 0, boughtPct: 0, wallets: 0, soldOut: 0, parts: [] }, notes,
  });

  const supplyRes = await rpc<{ value: { uiAmount: number | null } }>("getTokenSupply", [mint]);
  const supply = Number(supplyRes?.value?.uiAmount) || 0;
  if (!(supply > 0)) { notes.push("Supply could not be read."); return empty("none"); }

  // 1. reach the launch. First try the mint's own history (cheap when the token is quiet) …
  const pages = opt.maxHistoryPages ?? 4;
  let sigs: Sig[] = [];
  let before: string | undefined, reached = false;
  for (let p = 0; p < pages; p++) {
    const page = await rpc<Sig[]>("getSignaturesForAddress", [mint, { limit: 1000, ...(before ? { before } : {}) }]);
    sigs = sigs.concat(page || []);
    if (!page || page.length < 1000) { reached = true; break; }
    before = page[page.length - 1].signature;
  }
  if (!sigs.length) { notes.push("No transactions found for this mint."); return empty("none"); }
  opt.onPhase?.(0.12);
  let first: Sig[] = [], txs: any[] = [], via: Intel["via"] = "history", gap: Intel["gap"] = reached ? undefined : "deep";
  if (reached) {
    first = sigs.slice().reverse().filter((s) => !s.err).slice(0, opt.launchTxs ?? 60);
    txs = await pool(first, conc, async (s) => rpc<any>("getTransaction", [s.signature, TX]).catch(() => null));
    // an endpoint that prunes old blocks returns a short history without saying so: the first transaction must create the mint
    const head = txs.find(Boolean);
    if (!head || !createsMint(head, mint)) { gap = "pruned"; first = []; txs = []; }
  }
  // … and when bots have buried it under thousands of transactions, read the blocks around its creation time instead
  if (gap === "deep" && opt.createdAt) {
    const b = await launchBlocks(rpc, mint, opt.createdAt, opt.blockWindow ?? 3);
    if (b === "gone") gap = "pruned";
    else if (b) { first = b.first; txs = b.txs; via = "blocks"; gap = undefined; }
  }
  if (gap) {
    notes.push(gap === "pruned" ? "This endpoint no longer keeps the token's first transactions." : `More than ${(pages * 1000).toLocaleString("en-US")} transactions and no creation time to jump to: launch wallets are not mapped.`);
    return { ...empty("partial", sigs.length), gap };
  }
  const created = txs.find(Boolean);
  const dev = opt.dev || feePayer(created);
  // what happened at launch is measured against the supply that existed then: a later burn must not inflate those shares
  const minted = (created?.meta?.postTokenBalances || []).filter((b: any) => b?.mint === mint).reduce((s2: number, b: any) => s2 + Number(b.uiTokenAmount?.uiAmount || 0), 0);
  const base = Math.max(supply, minted);
  if (supply < base * 0.99) notes.push(`${round((1 - supply / base) * 100, 1)}% of the original supply has been burned; launch shares are of the original supply.`);
  const launchSlot = first[0]?.slot ?? null, launchTime = first[0]?.blockTime ?? null;
  const skip = new Set([...(opt.pools || [])]);
  // every token account met in the transactions, by "owner|mint": lets balances be read account by account,
  // which any node can serve, instead of searching by owner (needs an index our own node does not keep)
  const seen2 = new Map<string, Set<string>>();
  const seeAccounts = (tx: any) => {
    const keys = keysOf(tx);
    for (const b of [...(tx?.meta?.preTokenBalances || []), ...(tx?.meta?.postTokenBalances || [])]) {
      const addr = keys[b?.accountIndex];
      if (!addr || !b.owner || !b.mint) continue;
      const k = b.owner + "|" + b.mint;
      seen2.set(k, (seen2.get(k) || new Set()).add(addr));
    }
  };
  type Parsed = { data?: { parsed?: { info?: { mint?: string; owner?: string; tokenAmount?: { uiAmount: number | null } } } } } | null;
  const balanceOf = async (owner: string, mintId: string): Promise<number> => {
    const known = opt.readAccounts ? [...(seen2.get(owner + "|" + mintId) || [])].slice(0, 20) : [];
    if (known.length) {
      try {
        const r = await rpc<{ value: Parsed[] }>("getMultipleAccounts", [known, { encoding: "jsonParsed" }]);
        // a closed account reads as null: nothing held there
        return (r?.value || []).reduce((s2, a) => { const i = a?.data?.parsed?.info; return s2 + (i && i.mint === mintId && i.owner === owner ? Number(i.tokenAmount?.uiAmount) || 0 : 0); }, 0);
      } catch { /* fall back to the search by owner */ }
    }
    const r = await rpc<{ value: { account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }[] }>("getTokenAccountsByOwner", [owner, { mint: mintId }, { encoding: "jsonParsed" }]);
    return (r?.value || []).reduce((s2, a) => s2 + (Number(a.account.data.parsed.info.tokenAmount.uiAmount) || 0), 0);
  };
  const buys: EarlyBuy[] = [];
  const together: string[][] = [];               // wallets that bought inside one transaction
  const sold = new Map<string, number>();
  let devBought = 0, devLater = 0, devPulled = 0, devSold = 0, devToProgram = 0, devAccount: string | null = null;
  const programs = new Map<string, number>();    // program id ("" when unknown) → tokens of the deployer it now controls
  const deposits = new Map<string, { lp: string; tokens: number }>();   // pool account → LP mint the deployer got for its deposit
  const pools: Intel["dev"]["pools"] = [];
  const movedTo = new Map<string, number>();     // tokens the deployer sent to other owners (not a sale)
  /** What a transaction did with the deployer's tokens: a sale pays SOL back, anything else is a transfer. */
  const devFlow = (tx: any, time: number | null) => {
    if (!tx || !dev) return;
    const deltas = tokenDeltas(tx, mint);
    const mine = deltas.find((d) => d.owner === dev);
    if (!mine) return;
    for (const b of tx.meta?.postTokenBalances || []) if (b?.mint === mint && b.owner === dev) devAccount = keysOf(tx)[b.accountIndex] || devAccount;
    if (mine.delta > 0) {
      // where it came from decides what it is: a wallet handing back what the deployer had sent it (netted off —
      // spreading tokens out and pulling them in again is not two acquisitions), its own pool, or the market
      const givers = deltas.filter((d) => d.delta < 0 && d.owner !== dev);
      const out = givers.reduce((s2, d) => s2 - d.delta, 0) || 1;
      let rest = mine.delta;
      for (const g of givers) {
        const share = (mine.delta * -g.delta) / out;
        const back = Math.min(movedTo.get(g.owner) || 0, share);
        if (back > 0) { const left = (movedTo.get(g.owner) || 0) - back; if (left > 1e-9) movedTo.set(g.owner, left); else movedTo.delete(g.owner); rest -= back; }
        if (deposits.has(g.owner)) { devPulled += share - back; rest -= share - back; }
      }
      if (rest <= 1e-9) return;
      if (time != null && launchTime != null && time - launchTime > 60) devLater += rest; else devBought += rest;
      return;
    }
    const idx = keysOf(tx).indexOf(dev);
    const gotSol = idx >= 0 ? ((tx.meta.postBalances[idx] || 0) - (tx.meta.preBalances[idx] || 0)) / 1e9 : 0;
    const others = otherDeltas(tx, dev, mint);
    // a sale pays the deployer: SOL, or wrapped SOL / USDC when the proceeds are not unwrapped
    if (gotSol > 0.0005 || [...others.entries()].some(([m, v]) => QUOTES.has(m) && v > 0)) { devSold -= mine.delta; return; }
    const takers = deltas.filter((d) => d.delta > 0 && d.owner !== dev);
    const sum = takers.reduce((s2, d) => s2 + d.delta, 0) || 1;
    // tokens out and a new token in (not a quote currency): that is a liquidity deposit, and what came back is the LP token
    const lp = [...others.entries()].find(([m, v]) => !QUOTES.has(m) && v > 0)?.[0];
    for (const t of takers) {
      const part = (-mine.delta * t.delta) / sum;
      movedTo.set(t.owner, (movedTo.get(t.owner) || 0) + part);
      if (lp) { const cur = deposits.get(t.owner); deposits.set(t.owner, { lp, tokens: (cur?.tokens || 0) + part }); }
    }
  };
  txs.forEach((tx, i) => {
    if (!tx) return;
    seeAccounts(tx);
    devFlow(tx, first[i].blockTime);
    const payer = feePayer(tx), signers = new Set(signersOf(tx));
    const tipped = !!opt.tipAccounts && keysOf(tx).some((k) => opt.tipAccounts!.has(k));
    const here: string[] = [];
    const all = tokenDeltas(tx, mint);
    const fromDev = !!dev && all.some((d) => d.owner === dev && d.delta < 0);
    for (const d of all) {
      if (skip.has(d.owner) || d.owner === dev) continue;
      if ((Math.abs(d.delta) / base) * 100 < DUST_PCT) continue;
      // a wallet counts when it signed the trade — or, for tokens received, when it is a plain wallet somebody else bought for.
      // Pools, curves and vaults move tokens in every swap: they never sign and no private key controls them.
      const signed = signers.has(d.owner);
      // (tokens the deployer hands out itself are transfers, followed separately — not buys)
      const giftee = !signed && d.delta > 0 && !fromDev && !!opt.isOnCurve && opt.isOnCurve(d.owner);
      if (!signed && !giftee) continue;
      if (d.delta > 0) {
        const idx = keysOf(tx).indexOf(d.owner);
        const sol = idx >= 0 ? Math.max(0, ((tx.meta.preBalances[idx] || 0) - (tx.meta.postBalances[idx] || 0)) / 1e9) : 0;
        buys.push({ wallet: d.owner, slot: first[i].slot, time: first[i].blockTime, tokens: d.delta, sol, sig: first[i].signature, tipped, payer: payer && payer !== d.owner ? payer : null });
        here.push(d.owner);
      } else sold.set(d.owner, (sold.get(d.owner) || 0) - d.delta);
    }
    if (here.length > 1) together.push(here);
  });

  // 2b. follow the deployer's own token account past the launch window: sold, or quietly moved elsewhere?
  if (dev && devAccount) {
    try {
      const seen = new Set(first.map((s) => s.signature));
      const all = (await rpc<typeof sigs>("getSignaturesForAddress", [devAccount, { limit: 1000 }])).filter((s) => !s.err && !seen.has(s.signature)).reverse();
      // a busy deployer account (thousands of dust airdrops): read both ends — the exits right after launch and what it is doing now
      const cap = opt.devTxs ?? 160, head = Math.ceil(cap * 0.6);
      const mine = all.length <= cap ? all : [...all.slice(0, head), ...all.slice(all.length - (cap - head))];
      if (all.length > cap) notes.push(`The deployer's token account has ${all.length >= 999 ? "1,000+" : all.length} transactions; ${cap} were read.`);
      const more = await pool(mine, conc, async (s) => rpc<any>("getTransaction", [s.signature, TX]).catch(() => null));
      more.forEach((tx, i) => { if (tx) seeAccounts(tx); devFlow(tx, mine[i].blockTime ?? Infinity); });
    } catch { notes.push("The deployer's later transfers could not be read."); }
  }
  // dust-sized pieces sprayed over many wallets are an airdrop (it inflates the holder count), not a stash
  let airdropTokens = 0, airdropWallets = 0;
  for (const [a, v] of [...movedTo.entries()]) if ((v / base) * 100 < DUST_PCT) { airdropTokens += v; airdropWallets++; movedTo.delete(a); }
  // a recipient no private key controls is a pool, locker or vault — not a wallet. Whether the deployer can get the
  // tokens back depends on what it is: a pool it holds the LP tokens of can be pulled, so those are measured below.
  const receivers = [...movedTo.entries()];
  if (receivers.length) {
    let owners: (string | null)[] = receivers.map(() => null);
    try {
      const info = await rpc<{ value: ({ owner: string } | null)[] }>("getMultipleAccounts", [receivers.map(([a]) => a), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
      owners = receivers.map((_, i) => info?.value?.[i]?.owner || null);
    } catch { /* fall back to the curve test alone */ }
    receivers.forEach(([a, v], i) => {
      const prog = owners[i] && owners[i] !== SYSTEM ? owners[i] : null;
      const offCurve = !!opt.isOnCurve && !opt.isOnCurve(a);
      if (!prog && !offCurve && !skip.has(a)) return;       // an ordinary wallet: stays in movedTo
      devToProgram += v; movedTo.delete(a);
      programs.set(prog || "", (programs.get(prog || "") || 0) + v);
      const dep = deposits.get(a);
      if (dep) pools.push({ pool: a, label: PROGRAMS[prog || ""] || "liquidity pool", depositedPct: round((dep.tokens / base) * 100), lpSharePct: null, holdsPct: null, controlsPct: null });
    });
  }
  // how much of each pool is still the deployer's to pull: its share of the LP tokens × what the pool holds now
  await pool(pools.slice(0, 3), conc, async (pl) => {
    try {
      const lp = deposits.get(pl.pool)!.lp;
      const [lpSupply, mine, held] = await Promise.all([rpc<{ value: { uiAmount: number | null } }>("getTokenSupply", [lp]), balanceOf(dev!, lp), balanceOf(pl.pool, mint)]);
      const total = Number(lpSupply?.value?.uiAmount) || 0;
      pl.lpSharePct = total > 0 ? round((mine / total) * 100) : 0;
      pl.holdsPct = round((held / supply) * 100);
      pl.controlsPct = round((pl.holdsPct * pl.lpSharePct) / 100);
    } catch { /* left unknown */ }
  });
  const poolPct = round(pools.reduce((s2, x) => s2 + (x.controlsPct || 0), 0));

  opt.onPhase?.(0.45);
  // 3. the wallets worth tracing: biggest launch buyers first
  const byWallet = new Map<string, { tokens: number; slot: number; time: number | null; tipped: boolean; payer: string | null }>();
  for (const b of buys) {
    const cur = byWallet.get(b.wallet);
    byWallet.set(b.wallet, { tokens: (cur?.tokens || 0) + b.tokens, slot: Math.min(cur?.slot ?? b.slot, b.slot), time: cur?.time ?? b.time, tipped: !!cur?.tipped || b.tipped, payer: cur?.payer ?? b.payer });
  }
  const ranked = [...byWallet.entries()].sort((a, b) => b[1].tokens - a[1].tokens).slice(0, opt.maxWallets ?? 24);
  const targets = [...new Set([...(dev ? [dev] : []), ...[...movedTo.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w), ...ranked.map(([w]) => w)])];
  let done = 0;
  const total = targets.length * 2;
  const tick = () => opt.onProgress?.(++done, total);

  // 4. balance now + first transaction (age and funder) of each
  const balances = await pool(targets, conc, async (w) => {
    try { return await balanceOf(w, mint); } catch { return null; } finally { tick(); }
  });
  const origins = await pool(targets, conc, async (w) => {
    try {
      const page = await rpc<{ signature: string; blockTime: number | null }[]>("getSignaturesForAddress", [w, { limit: 1000 }]);
      if (!page?.length) return { firstSeen: null, funder: null, aged: false };
      if (page.length >= 1000) return { firstSeen: null, funder: null, aged: true };
      const oldest = page[page.length - 1];
      const tx = await rpc<any>("getTransaction", [oldest.signature, TX]).catch(() => null);
      return { firstSeen: oldest.blockTime ?? null, funder: tx ? funderOf(tx, w) : null, aged: false };
    } catch { return { firstSeen: null, funder: null, aged: false }; } finally { tick(); }
  });

  const nodes: WalletNode[] = targets.map((w, i) => {
    const info = byWallet.get(w), o = origins[i];
    const isDev = w === dev;
    const sameSlot = !!info && launchSlot != null && info.slot - launchSlot <= 1;
    const got = movedTo.get(w) || 0;
    return {
      address: w, role: isDev ? "dev" : got > 0 ? "moved" : sameSlot ? "bundle" : info && launchTime != null && info.time != null && info.time - launchTime <= 10 ? "sniper" : "early",
      boughtPct: round(((isDev ? devBought : info?.tokens || 0) / base) * 100), nowPct: balances[i] == null ? null : round((balances[i]! / supply) * 100),
      fromDevPct: round((got / base) * 100),
      firstSeen: o.firstSeen, fresh: !!o.firstSeen && launchTime != null && launchTime - o.firstSeen < 86_400 && launchTime - o.firstSeen > -3600, aged: o.aged,
      funder: o.funder, payer: info?.payer ?? null, cluster: null,
    };
  });

  // a funder shared by several launch wallets only links them when it is not a busy (exchange-like) wallet
  const shared = new Map<string, number>();
  for (const n of nodes) if (n.funder && n.funder !== dev) shared.set(n.funder, (shared.get(n.funder) || 0) + 1);
  const busy = new Set<string>();
  await pool([...shared.entries()].filter(([, c]) => c > 1).map(([f]) => f), conc, async (f) => {
    try { const page = await rpc<unknown[]>("getSignaturesForAddress", [f, { limit: 1000 }]); if ((page?.length || 0) >= 1000) busy.add(f); } catch { /* treat as not busy */ }
  });
  const clusters = clusterWallets(nodes, dev, busy, together);
  if (busy.size) notes.push(`${busy.size} shared funder${busy.size === 1 ? " is a" : "s are"} busy wallet${busy.size === 1 ? "" : "s"} (exchange-like): not counted as a link.`);

  // 5. insiders: the dev, everything linked to the dev, linked clusters and wallets that bought in the launch block
  const insider = (n: WalletNode) => n.role === "dev" || n.role === "bundle" || n.cluster != null;
  const ins = nodes.filter(insider);
  const part = (label: string, list: WalletNode[]) => ({ label, pct: round(list.reduce((s, n) => s + (n.nowPct || 0), 0)), wallets: list.length });
  const devNode = nodes.find((n) => n.role === "dev");
  const devLinked = nodes.filter((n) => n.cluster === "dev" && n.role !== "dev");
  const movedTotal = [...movedTo.values()].reduce((s2, v) => s2 + v, 0);
  const otherClusters = nodes.filter((n) => n.cluster && n.cluster !== "dev" && n.role !== "dev");
  const loneBundle = nodes.filter((n) => n.role === "bundle" && !n.cluster);
  const window = buys.filter((b) => launchSlot != null && b.slot - launchSlot <= 1);
  const minute = buys.filter((b) => launchTime != null && b.time != null && b.time - launchTime <= 60);
  const uniq = (list: EarlyBuy[]) => new Set(list.map((b) => b.wallet)).size;
  const pct = (list: EarlyBuy[]) => round((list.reduce((s, b) => s + b.tokens, 0) / base) * 100);
  if (nodes.some((n) => n.nowPct == null)) notes.push("Some balances could not be read; holdings are a lower bound.");
  return {
    mint, at: Date.now(), coverage: "launch", via, txCount: sigs.length,
    dev: { address: dev, nowPct: devNode?.nowPct ?? null, boughtPct: round((devBought / base) * 100), laterPct: round((devLater / base) * 100), pulledPct: round((devPulled / base) * 100), soldPct: round((devSold / base) * 100), movedPct: round((movedTotal / base) * 100), programPct: round((devToProgram / base) * 100),
      programs: [...programs.entries()].sort((a, b) => b[1] - a[1]).map(([p, v]) => ({ program: p || null, label: PROGRAMS[p] || (p ? "program " + p.slice(0, 4) + "…" + p.slice(-4) : "program-controlled account"), pct: round((v / base) * 100) })),
      pools, poolPct,
      airdropPct: round((airdropTokens / base) * 100), airdropWallets,
      unknownPct: devNode?.nowPct == null ? 0 : Math.max(0, round(((devBought + devLater + devPulled - devSold - movedTotal - devToProgram - airdropTokens - (balances[targets.indexOf(dev!)] || 0)) / base) * 100)),
    },
    launch: { slot: launchSlot, time: launchTime, windowSec: Math.max(0, (first[first.length - 1]?.blockTime ?? launchTime ?? 0) - (launchTime ?? 0)), sameSlotBuyers: uniq(window), sameSlotPct: pct(window), firstMinuteBuyers: uniq(minute), firstMinutePct: pct(minute), tipped: uniq(buys.filter((b) => b.tipped)) },
    wallets: nodes, clusters,
    insiders: {
      nowPct: round(ins.reduce((s, n) => s + (n.nowPct || 0), 0) + poolPct), // what insiders took from the market; tokens the deployer then handed to its own wallets are the same tokens, not more
      boughtPct: round(ins.reduce((s, n) => s + n.boughtPct, 0)), wallets: ins.length,
      soldOut: ins.filter((n) => n.nowPct != null && n.nowPct < 0.01 && n.boughtPct + n.fromDevPct > 0).length,
      parts: [part("Deployer holds", devNode ? [devNode] : []), ...(pools.length ? [{ label: "Deployer can pull", pct: poolPct, wallets: pools.length }] : []), part("Dev-linked hold", devLinked), part("Linked groups hold", otherClusters), part("Launch-block buyers hold", loneBundle)].filter((p) => p.wallets > 0),
    },
    notes,
  };
}

// ---------------------------------------------------------------------------------------------------------
// What kind of token is this? Deterministic rules over evidence we fetched ourselves; the model only words it.
// ---------------------------------------------------------------------------------------------------------
export interface RepoFacts {
  url: string; stars: number; forks: number; pushedAt: number | null; createdAt: number | null; sizeKb: number; language: string | null; archived: boolean; fork: boolean;
  /** how the repository points back at this token (its homepage is the token's site, or its README names the mint); null: it does not */
  linkedBy: "homepage" | "readme" | "owner" | null;
}
export interface SiteFacts {
  url: string; ok: boolean;
  mentionsMint: boolean;      // the page carries this token's address: the only proof the site is the token's own
  title: string | null; description: string | null; github: string | null; docs: string | null; app: boolean; bytes: number;
}
export interface TokenFacts {
  symbol: string; name: string; launchpad: string | null; createdAt: number | null; verified: boolean;
  devMints: number | null; devMigrations: number | null; holders: number | null; top10Pct: number | null;
  socials: { twitter?: string; website?: string; telegram?: string };
  websiteKind?: "site" | "github" | "social" | null;
}
export type Kind = "tech" | "project" | "meme";
export interface Verdict {
  kind: Kind;
  label: string;                  // short chip text
  basis: string[];                // the evidence behind the kind, strongest first
  flags: { level: "bad" | "warn" | "good"; text: string }[];   // insider / deployer behaviour
}

const DAY = 86_400_000;
const PADS: Record<string, string> = { "met-dbc": "a Meteora bonding curve", pumpswap: "PumpSwap", "raydium-launchlab": "Raydium LaunchLab", "letsbonk.fun": "LetsBonk" };
const pctText = (v: number) => (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2)) + "%";

export function classify(t: TokenFacts, intel: Intel | null, site: SiteFacts | null, repo: RepoFacts | null, now = Date.now()): Verdict {
  const basis: string[] = [];
  let kind: Kind = "meme";
  // code: a public repository that existed before the token and is still being worked on
  const stars = (r: RepoFacts) => `${r.stars.toLocaleString("en-US")} star${r.stars === 1 ? "" : "s"}`;
  if (repo && !repo.archived) {
    const idle = repo.pushedAt ? Math.round((now - repo.pushedAt) / DAY) : null;
    const older = !!(repo.createdAt && t.createdAt && repo.createdAt < t.createdAt - DAY);
    const real = repo.sizeKb >= 200 && !repo.fork;
    kind = "project";
    if (!repo.linkedBy) basis.push(`A repository is linked (${stars(repo)}), but nothing in it points back to this token — it may be someone else's code.`);
    else if (repo.fork) basis.push("The linked repository is a fork of someone else's code.");
    else if (!real) basis.push("The linked repository is nearly empty.");
    else if (idle == null || idle > 45) basis.push(`The linked repository has not changed for ${idle ?? "many"} days.`);
    else if (!older && repo.stars < 25) basis.push("The repository was created after the token and has little traction.");
    else {
      kind = "tech";
      basis.push(`Public code: ${stars(repo)}, last commit ${idle === 0 ? "today" : idle + " d ago"}${older ? ", repository older than the token" : ""}${repo.language ? " (" + repo.language + ")" : ""}; ${repo.linkedBy === "readme" ? "its README names this mint" : repo.linkedBy === "homepage" ? "its homepage is the token's site" : "its owner lists the token's site"}.`);
    }
  } else if (repo?.archived) { kind = "project"; basis.push("The linked repository is archived."); }
  const social = t.websiteKind === "social";
  if (site?.ok && !site.mentionsMint) {
    // memecoins routinely point their "website" at a famous project: a page that never names the token proves nothing
    basis.push("The website never mentions this token's address — it may be someone else's site.");
  } else if (site?.ok) {
    if (kind === "meme" && (site.docs || site.app)) { kind = "project"; basis.push(`The website links ${[site.docs && "docs", site.app && "an app"].filter(Boolean).join(" and ")} — a product is claimed, no code to verify.`); }
    else if (kind === "meme") basis.push("The website is a landing page: no docs, app or code linked.");
  } else if (t.socials.website && !social && t.websiteKind !== "github") basis.push("The listed website did not load.");
  if (kind === "meme") {
    if (social) basis.push("The website link is a social or listing page, not a site of its own.");
    else if (!t.socials.website) basis.push("No website: nothing but the token itself.");
    if (t.launchpad) basis.push(`Launched on ${PADS[t.launchpad] || t.launchpad}.`);
  }
  if (t.verified) basis.push("Verified by Jupiter.");

  const flags: Verdict["flags"] = [];
  const launches = t.devMints ?? 0, grads = t.devMigrations ?? 0;
  if (launches >= 5 && grads / launches < 0.1) flags.push({ level: "bad", text: `Serial deployer: ${launches} launches, ${grads} graduated.` });
  else if (launches >= 5) flags.push({ level: "warn", text: `Deployer has launched ${launches} tokens (${grads} graduated).` });
  else if (launches === 1) flags.push({ level: "good", text: "Deployer's first token." });
  if (intel && intel.coverage === "launch") {
    const d = intel.dev;
    if (d.boughtPct + d.laterPct >= 1) {
      const pooled = d.pools.reduce((s, x) => s + x.depositedPct, 0);
      const where = [
        d.soldPct >= 0.5 && `sold ${pctText(d.soldPct)}`, d.movedPct >= 0.5 && `moved ${pctText(d.movedPct)} to other wallets`,
        d.programPct - pooled >= 0.5 && `${pctText(d.programPct - pooled)} went to ${d.programs[0]?.program && PROGRAMS[d.programs[0].program] && !d.pools.length ? "the " + d.programs[0].label : "a program-controlled account (pool, lock or vault)"}`,
        pooled >= 0.5 && `put ${pctText(pooled)} into a ${d.pools[0].label} of its own${d.pulledPct >= 0.5 ? ` and pulled ${pctText(d.pulledPct)} back out` : ""}`,
        (d.nowPct || 0) >= 0.5 && `still holds ${pctText(d.nowPct || 0)}`,
      ].filter(Boolean);
      const took = d.boughtPct >= 0.5 ? `took ${pctText(d.boughtPct)} at launch${d.laterPct >= 0.5 ? ` and picked up ${pctText(d.laterPct)} later` : ""}` : `picked up ${pctText(d.laterPct)} after launch`;
      const had = d.boughtPct + d.laterPct;
      const emptied = d.pools.filter((x) => x.holdsPct != null && x.holdsPct < 0.05 && x.depositedPct >= 1);
      if (d.poolPct >= 1) flags.push({ level: d.poolPct >= 10 ? "bad" : "warn", text: `Deployer holds the LP tokens of a pool it seeded and can pull ${pctText(d.poolPct)} of supply out of it.` });
      else if (emptied.length) flags.push({ level: "bad", text: `The pool the deployer seeded with ${pctText(emptied.reduce((s, x) => s + x.depositedPct, 0))} of supply has been emptied.` });
      flags.push({ level: d.soldPct >= 5 || d.soldPct >= had * 0.5 || d.movedPct >= 2 ? "bad" : had >= 10 ? "warn" : "good", text: `Deployer ${took}${where.length ? ": " + where.join(", ") : ""}.` });
    }
    if (d.unknownPct >= 1) flags.push({ level: "warn", text: `${pctText(d.unknownPct)} of supply left the deployer in transfers that were not read.` });
    if (d.airdropWallets >= 50) flags.push({ level: "warn", text: `Deployer sprayed dust to ${d.airdropWallets.toLocaleString("en-US")} wallets (${pctText(d.airdropPct)} of supply): the holder count is inflated.` });
    if (intel.launch.sameSlotPct >= 3) flags.push({ level: intel.launch.sameSlotPct >= 15 ? "bad" : "warn", text: `${intel.launch.sameSlotBuyers} wallet${intel.launch.sameSlotBuyers === 1 ? "" : "s"} bought ${pctText(intel.launch.sameSlotPct)} in the launch block${intel.launch.tipped ? ` (${intel.launch.tipped} paid a tip to land first)` : ""}.` });
    const linked = intel.clusters.filter((c) => c.wallets.length > 1 || c.id === "dev");
    const linkedNow = round(linked.filter((c) => c.id !== "dev").reduce((s, c) => s + c.nowPct, 0));
    const groups = linked.filter((c) => c.id !== "dev").length;
    if (groups) flags.push({ level: linkedNow >= 5 ? "bad" : "warn", text: `${groups} linked group${groups === 1 ? "" : "s"} of launch wallets (same funder, fee payer or transaction) hold${groups === 1 ? "s" : ""} ${pctText(linkedNow)} now.` });
    const ins = intel.insiders;
    if (ins.wallets > 0) {
      if (ins.nowPct < 0.05 && ins.boughtPct >= 1) flags.push({ level: ins.boughtPct >= 20 ? "warn" : "good", text: `Launch insiders took ${pctText(ins.boughtPct)} and have sold all of it.` });
      else flags.push({ level: ins.nowPct >= 20 ? "bad" : ins.nowPct >= 8 ? "warn" : "good", text: `Launch insiders hold ${pctText(ins.nowPct)} now (took ${pctText(ins.boughtPct)}, ${ins.soldOut} of ${ins.wallets} wallets are out).` });
    }
  } else if (intel?.coverage === "partial") flags.push({ level: "warn", text: "The launch could not be read; insider share is unknown." });
  const label = kind === "tech" ? "Tech · code verified" : kind === "project" ? "Project · claims unverified" : "Meme";
  return { kind, label, basis, flags };
}
