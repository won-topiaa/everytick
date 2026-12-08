/** Wallet token holdings: SPL + Token-2022 balances priced through Jupiter + on-chain metadata fallback. */
import { PublicKey } from "@solana/web3.js";
import { parseMetaplexMeta, parseMintMeta, type MintMeta } from "@/features/spot/model/mintmeta";
import { USDC } from "@/features/wallet/model/pnl";
import { ataOf } from "@/features/wallet/send";
import { cap } from "@/lib/bounded";
import { knownTokenMeta, resolveTokenIconSrc } from "@/lib/known-tokens";
import { rpc } from "../../../lib/server/rpc";
import { prefetchMint } from "./icons";
import { JUP_HOST, jupAcquire, jupHeaders, jupSaw429 } from "./jupbudget";
import { rememberIcon, shape, type RawToken, type Token } from "./tokens";

const JUP = process.env.JUP_TOKENS_URL || JUP_HOST + "/tokens/v2";
const SOL = "So11111111111111111111111111111111111111112";
const METAPLEX_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const priceCache = new Map<string, { at: number; raw: RawToken }>();
const chainMetaCache = new Map<string, { at: number; meta: MintMeta | null }>();

export interface Holding {
  token: Token | null;
  mint: string;
  amount: number;
  /** base units held, as a decimal string */
  raw?: string;
  usd: number | null;
  price: number | null;
  program: "spl" | "token-2022";
}

function metaplexPda(mint: string): string | null {
  try {
    const pk = new PublicKey(mint);
    return PublicKey.findProgramAddressSync(
      [Buffer.from("metadata"), METAPLEX_PROGRAM.toBuffer(), pk.toBuffer()],
      METAPLEX_PROGRAM,
    )[0].toBase58();
  } catch {
    return null;
  }
}

async function resolveOnChainMeta(mints: string[]): Promise<Map<string, MintMeta>> {
  const out = new Map<string, MintMeta>();
  const ask: string[] = [];
  const now = Date.now();
  for (const m of mints) {
    const c = chainMetaCache.get(m);
    if (c && now - c.at < 3_600_000) {
      if (c.meta) out.set(m, c.meta);
    } else {
      ask.push(m);
    }
  }
  for (let i = 0; i < ask.length; i += 40) {
    const batch = ask.slice(i, i + 40);
    const pubkeys: string[] = [];
    const pairs: { mint: string; mintIdx: number; pdaIdx: number }[] = [];
    for (const m of batch) {
      const mintIdx = pubkeys.length;
      pubkeys.push(m);
      const pda = metaplexPda(m);
      const pdaIdx = pda ? pubkeys.length : -1;
      if (pda) pubkeys.push(pda);
      pairs.push({ mint: m, mintIdx, pdaIdx });
    }
    const res = await rpc<{ value: ({ data: [string, string] } | null)[] }>(
      "getMultipleAccounts",
      [pubkeys, { encoding: "base64", commitment: "confirmed" }],
      4500,
    ).catch(() => null);
    if (!res?.value) continue;
    for (const { mint, mintIdx, pdaIdx } of pairs) {
      const mintBuf = res.value[mintIdx]?.data?.[0] ? Buffer.from(res.value[mintIdx]!.data[0], "base64") : null;
      const pdaBuf = pdaIdx >= 0 && res.value[pdaIdx]?.data?.[0] ? Buffer.from(res.value[pdaIdx]!.data[0], "base64") : null;
      const parsed = (mintBuf && parseMintMeta(mintBuf)) || (pdaBuf && parseMetaplexMeta(pdaBuf)) || null;
      cap(chainMetaCache.set(mint, { at: now, meta: parsed }), 20_000);
      if (parsed) {
        out.set(mint, parsed);
        if (parsed.uri) {
          rememberIcon(mint, parsed.uri);
          prefetchMint(mint, parsed.uri);
        }
      }
    }
  }
  return out;
}

export async function priced(mints: string[]): Promise<Map<string, RawToken>> {
  const out = new Map<string, RawToken>();
  const need: string[] = [];
  const now = Date.now();
  for (const m of mints) {
    const c = priceCache.get(m);
    if (c && now - c.at < 30_000) out.set(m, c.raw);
    else need.push(m);
  }
  for (let i = 0; i < need.length; i += 100) {
    const batch = need.slice(i, i + 100);
    try {
      if (!(await jupAcquire("trade", 1200))) {
        for (const m of batch) {
          const stale = priceCache.get(m);
          if (stale && now - stale.at < 600_000) out.set(m, stale.raw);
        }
        continue;
      }
      const r = await fetch(JUP + "/search?query=" + batch.join(","), {
        signal: AbortSignal.timeout(7000),
        headers: jupHeaders(JUP),
      });
      if (r.status === 429) jupSaw429();
      if (!r.ok) {
        for (const m of batch) {
          const stale = priceCache.get(m);
          if (stale && now - stale.at < 600_000) out.set(m, stale.raw);
        }
        continue;
      }
      const rows = (await r.json()) as RawToken[];
      for (const t of rows) {
        out.set(t.id, t);
        cap(priceCache.set(t.id, { at: now, raw: t }), 20_000);
        if (t.icon) prefetchMint(t.id, t.icon);
      }
    } catch {
      for (const m of batch) {
        const stale = priceCache.get(m);
        if (stale && now - stale.at < 600_000) out.set(m, stale.raw);
      }
    }
  }
  return out;
}

function fallbackHoldingToken(mint: string, decimals: number, program: "spl" | "token-2022", chainMeta?: MintMeta): Token {
  const known = knownTokenMeta(mint);
  const symbol = known?.symbol || chainMeta?.symbol || mint.slice(0, 4);
  const name = known?.name || chainMeta?.name || "Token";
  const icon = resolveTokenIconSrc(mint, null);
  return {
    mint,
    name,
    symbol,
    icon,
    decimals: known?.decimals ?? decimals,
    dev: null,
    launchpad: null,
    program,
    createdAt: null,
    graduatedAt: null,
    graduatedPool: null,
    price: mint === USDC ? 1 : null,
    mcap: null,
    fdv: null,
    liquidity: null,
    holders: null,
    change5m: null,
    change1h: null,
    change24h: null,
    vol5m: 0,
    vol1h: 0,
    vol24h: 0,
    buys1h: 0,
    sells1h: 0,
    traders1h: 0,
    netBuyers5m: 0,
    organic: null,
    organicLabel: null,
    verified: !!known,
    dev_pct: null,
    top10_pct: null,
    devMints: null,
    devMigrations: null,
    mintRenounced: null,
    freezeRenounced: null,
    socials: {},
    curve: null,
    risk: known ? 0 : 25,
    flags: [],
    stage: "live",
  };
}

/** `solUsd` is the dollar worth of the SOL held (sol × price), not SOL's price. */
export async function holdings(owner: string): Promise<{ phoenixUsdc: number; sol: number; solUsd: number | null; total: number; rows: Holding[] }> {
  const [lam, spl, t22] = await Promise.all([
    rpc<{ value: number }>("getBalance", [owner, { commitment: "confirmed" }], 6000),
    rpc<{ value: { pubkey: string; account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null; decimals: number; amount: string } } } } } }[] }>("getTokenAccountsByOwner", [owner, { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }, { encoding: "jsonParsed", commitment: "confirmed" }], 8000),
    rpc<{ value: { pubkey: string; account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null; decimals: number; amount: string } } } } } }[] }>("getTokenAccountsByOwner", [owner, { programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }, { encoding: "jsonParsed", commitment: "confirmed" }], 8000),
  ]);
  const bal = new Map<string, { amount: number; raw: bigint; decimals: number; program: "spl" | "token-2022" }>();
  for (const [list, program] of [[spl.value, "spl"], [t22.value, "token-2022"]] as const) {
    for (const a of list) {
      const info = a.account.data.parsed.info;
      const amt = info.tokenAmount.uiAmount || 0;
      if (amt <= 0) continue;
      const cur = bal.get(info.mint);
      bal.set(info.mint, { amount: (cur?.amount || 0) + amt, raw: (cur?.raw || 0n) + BigInt(info.tokenAmount.amount || "0"), decimals: info.tokenAmount.decimals, program });
    }
  }
  const depositAccount = ataOf(new PublicKey(owner), new PublicKey(USDC), new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")).toBase58();
  const phoenixUsdc = spl.value.find((a) => a.pubkey === depositAccount)?.account.data.parsed.info.tokenAmount.uiAmount ?? 0;
  const mints = [...bal.keys()];
  const prices = await priced([SOL, ...mints]);
  const missingMetaMints = mints.filter((m) => !prices.has(m) && !knownTokenMeta(m));
  const chainMeta = missingMetaMints.length > 0 ? await resolveOnChainMeta(missingMetaMints) : new Map<string, MintMeta>();
  const solPrice = prices.get(SOL)?.usdPrice ?? null;
  const sol = lam.value / 1e9;
  const rows: Holding[] = mints.map((mint) => {
    const raw = prices.get(mint);
    const b = bal.get(mint)!;
    const known = knownTokenMeta(mint);
    let token = raw ? shape(raw, null) : fallbackHoldingToken(mint, b.decimals, b.program, chainMeta.get(mint));
    if (known?.localIcon) {
      token = { ...token, symbol: known.symbol, name: known.name, icon: known.localIcon };
    } else if (!token.icon) {
      token = { ...token, icon: resolveTokenIconSrc(mint, null) };
    }
    const amount = b.amount;
    const units = Number(b.raw) / 10 ** b.decimals;
    const per = raw?.usdPrice ?? (mint === USDC ? 1 : null);
    const price = per != null && amount > 0 && units > 0 ? per * (units / amount) : per;
    return { token, mint, amount, raw: b.raw.toString(), price, usd: per != null ? units * per : null, program: b.program };
  }).sort((a, b) => (b.usd || 0) - (a.usd || 0));
  const total = (solPrice != null ? sol * solPrice : 0) + rows.reduce((s, r) => s + (r.usd || 0), 0);
  return { phoenixUsdc, sol, solUsd: solPrice != null ? sol * solPrice : null, total, rows };
}
