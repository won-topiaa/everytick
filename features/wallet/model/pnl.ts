/**
 * A wallet's trades and the profit it has taken, from its own transactions.
 *
 * Input: for each transaction, how much of each token the wallet gained or lost (SOL counted as a token, with the
 * fee it paid added back). Nothing else is needed, so any DEX or router is covered without knowing its program.
 *
 * A trade is a transaction in which the wallet's holding of exactly one token moved one way and SOL, USDC or USDT
 * moved the other way. Everything else (a transfer, a token-for-token swap, a deposit into a pool) is not a trade
 * here and is counted as "other", never guessed at.
 *
 * Profit taken (realised) is by average cost: what a sale brought in, less what the sold amount cost on average.
 * Only what was bought inside the window we read has a known cost. A sale of more than that is reported apart as
 * "sold without a known cost"; its profit is not invented. A trade paid in SOL at a time we have no SOL price for
 * is left out and counted.
 */
export const SOL = "So11111111111111111111111111111111111111112";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const QUOTES = [SOL, USDC, USDT];

export interface Delta { mint: string; amount: number }
export interface WalletTx { sig: string; time: number; deltas: Delta[] }
export interface Trade { sig: string; time: number; mint: string; side: "buy" | "sell"; amount: number; quote: string; quoteAmount: number; usd: number | null }

/** below this a SOL change is rent or a tip, not the price of something (an account's rent is about 0.002 SOL) */
export const SOL_NOISE = 0.01;

export function tradeOf(tx: WalletTx, solUsd: (timeSec: number) => number | null): Trade | null {
  const by = new Map<string, number>();
  for (const d of tx.deltas) if (Number.isFinite(d.amount) && d.amount !== 0) by.set(d.mint, (by.get(d.mint) || 0) + d.amount);
  const tokens = [...by].filter(([m, a]) => !QUOTES.includes(m) && Math.abs(a) > 1e-9);
  if (tokens.length !== 1) return null;
  const [mint, amount] = tokens[0];
  // the paying side: a stable coin when one moved against the token, else SOL beyond rent
  const against = (m: string) => { const a = by.get(m) || 0; return Math.sign(a) === -Math.sign(amount) ? a : 0; };
  const stable = [USDC, USDT].map((m) => [m, against(m)] as const).filter(([, a]) => Math.abs(a) > 1e-6);
  let quote: string, q: number;
  if (stable.length === 1) [quote, q] = stable[0];
  else if (stable.length === 0 && Math.abs(against(SOL)) > SOL_NOISE) { quote = SOL; q = against(SOL); }
  else return null;
  const price = quote === SOL ? solUsd(tx.time) : 1;
  return { sig: tx.sig, time: tx.time, mint, side: amount > 0 ? "buy" : "sell", amount: Math.abs(amount), quote, quoteAmount: Math.abs(q), usd: price == null ? null : Math.abs(q) * price };
}

export interface TokenPnl { mint: string; boughtUsd: number; soldUsd: number; realisedUsd: number; unmatchedUsd: number; held: number; costUsd: number; buys: number; sells: number; last: number }
export interface WalletPnl {
  realisedUsd: number; boughtUsd: number; soldUsd: number;
  /** proceeds of sales whose cost is not known (bought before the window) */
  unmatchedUsd: number;
  /** trades left out because SOL had no price at their time */
  unpriced: number;
  trades: number; wins: number; closed: number;
  tokens: TokenPnl[];
}

export function realised(trades: Trade[]): WalletPnl {
  const byMint = new Map<string, TokenPnl>();
  let unpriced = 0, n = 0;
  for (const t of [...trades].sort((a, b) => a.time - b.time)) {
    if (t.usd == null) { unpriced++; continue; }
    n++;
    let k = byMint.get(t.mint);
    if (!k) byMint.set(t.mint, (k = { mint: t.mint, boughtUsd: 0, soldUsd: 0, realisedUsd: 0, unmatchedUsd: 0, held: 0, costUsd: 0, buys: 0, sells: 0, last: 0 }));
    k.last = t.time;
    if (t.side === "buy") { k.buys++; k.boughtUsd += t.usd; k.held += t.amount; k.costUsd += t.usd; continue; }
    k.sells++; k.soldUsd += t.usd;
    const known = Math.min(t.amount, k.held), share = t.amount > 0 ? known / t.amount : 0;
    if (known > 0) { const cost = k.costUsd * (known / k.held); k.realisedUsd += t.usd * share - cost; k.held -= known; k.costUsd -= cost; }
    k.unmatchedUsd += t.usd * (1 - share);
    if (k.held < 1e-9) { k.held = 0; k.costUsd = 0; }
  }
  const tokens = [...byMint.values()].sort((a, b) => Math.abs(b.realisedUsd) - Math.abs(a.realisedUsd) || b.last - a.last);
  const sum = (f: (k: TokenPnl) => number) => tokens.reduce((s, k) => s + f(k), 0);
  // a token counts as closed once something of it was sold against a known cost
  const closed = tokens.filter((k) => k.sells > 0 && k.soldUsd - k.unmatchedUsd > 0);
  return { realisedUsd: sum((k) => k.realisedUsd), boughtUsd: sum((k) => k.boughtUsd), soldUsd: sum((k) => k.soldUsd), unmatchedUsd: sum((k) => k.unmatchedUsd), unpriced, trades: n, wins: closed.filter((k) => k.realisedUsd > 0).length, closed: closed.length, tokens };
}

/**
 * The wallet's own changes in one transaction, from the node's answer (getTransaction, jsonParsed): its SOL with the
 * fee it paid added back, and each token account it owns. Wrapped SOL is SOL. A failed transaction changed nothing
 * but the fee, and is skipped.
 */
export function deltasOf(owner: string, tx: any): Delta[] | null {
  const meta = tx?.meta, keys: any[] = tx?.transaction?.message?.accountKeys || [];
  if (!meta || meta.err) return null;
  const at = keys.findIndex((k) => (typeof k === "string" ? k : k?.pubkey) === owner);
  const out = new Map<string, number>();
  if (at >= 0 && Array.isArray(meta.preBalances) && Array.isArray(meta.postBalances)) {
    const lamports = Number(meta.postBalances[at]) - Number(meta.preBalances[at]) + (at === 0 ? Number(meta.fee) || 0 : 0);
    if (lamports) out.set(SOL, lamports / 1e9);
  }
  const side = (list: any[], sign: 1 | -1) => { for (const b of list || []) if (b?.owner === owner && b.mint) out.set(b.mint, (out.get(b.mint) || 0) + sign * (Number(b.uiTokenAmount?.uiAmountString ?? b.uiTokenAmount?.uiAmount) || 0)); };
  side(meta.postTokenBalances, 1); side(meta.preTokenBalances, -1);
  return [...out].filter(([, a]) => Math.abs(a) > 1e-12).map(([mint, amount]) => ({ mint, amount }));
}

/**
 * What a node's answer for one listed transaction means. Our own node keeps transaction bodies for a limited time:
 * for an older one it answers "null" with no error (measured on the live node, 2026-11-13: a wallet whose 208
 * latest transactions were all listed, none returned). That is not a failure to try again; the transaction is
 * beyond what the node keeps. A null for something that happened in the last two minutes is the node not having
 * caught up, and is tried again.
 */
export function answerOf(tx: unknown, timeSec: number | null, nowMs: number): "read" | "beyond" | "again" {
  if (tx) return "read";
  return timeSec != null && nowMs - timeSec * 1000 < 120_000 ? "again" : "beyond";
}

/**
 * One transaction. Our node is asked first because it costs nothing; whatever it cannot give (it no longer keeps
 * it, it has not caught up to it, or it failed) is asked of the history lanes, which list every transaction they
 * were asked to list and so have each of them. `far` is null where there is no second place to ask.
 * "again": nobody has it and it is too new to be final everywhere, so it is asked for on the next look.
 * "beyond": nobody has it.
 *
 * (Until 2026-11-14 a young transaction our node did not have was only asked for "again", never of the history
 * lanes. A wallet that trades every few seconds has nothing but young transactions, so none was ever read: seen on
 * live as "Read 0 of 191".)
 */
export async function fetchTx(sig: string, timeSec: number | null, nowMs: number, near: (sig: string) => Promise<unknown>, far: ((sig: string) => Promise<unknown>) | null): Promise<{ tx: unknown; via: "near" | "far" } | "beyond" | "again"> {
  let tx: unknown = null;
  try { tx = await near(sig); } catch (e) { if (!far) throw e; }
  if (tx) return { tx, via: "near" };
  if (far) { const kept = await far(sig); if (kept) return { tx: kept, via: "far" }; }
  return answerOf(null, timeSec, nowMs) === "again" ? "again" : "beyond";
}

/**
 * A wallet at a glance, from what we have written down about it and nothing else: for the list of wallets a
 * trader follows, which must not cost a chain read per wallet each time it is drawn.
 * `known` is false for a wallet never looked up: there is nothing to say about it yet.
 */
export interface WalletBrief { owner: string; known: boolean; read: number; trades: number; realisedUsd: number; lastAt: number | null; last: { mint: string; side: "buy" | "sell"; usd: number | null; time: number } | null }
export function briefOf(owner: string, rows: readonly { time: number; trade: Trade | null }[] | null): WalletBrief {
  if (!rows) return { owner, known: false, read: 0, trades: 0, realisedUsd: 0, lastAt: null, last: null };
  const trades = rows.map((r) => r.trade).filter((t): t is Trade => !!t).sort((a, b) => b.time - a.time);
  const pnl = realised(trades), times = rows.map((r) => r.time).filter((t) => t > 0), newest = trades[0];
  return { owner, known: true, read: rows.length, trades: pnl.trades, realisedUsd: pnl.realisedUsd, lastAt: times.length ? Math.max(...times) : null, last: newest ? { mint: newest.mint, side: newest.side, usd: newest.usd, time: newest.time } : null };
}
