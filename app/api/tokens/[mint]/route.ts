import { PublicKey } from "@solana/web3.js";
import { parseMetaplexMeta, parseMintMeta } from "@/features/spot/model/mintmeta";
import { cgTokenDetail } from "@/features/spot/server/coingecko";
import { rememberIcon, rememberLaunchPool, tokenLookup } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { rpc } from "@/lib/server/rpc";

export const dynamic = "force-dynamic";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const TOKEN_SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const METAPLEX_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

function metaplexPda(mint: string): string | null {
  try {
    return PublicKey.findProgramAddressSync(
      [Buffer.from("metadata"), METAPLEX_PROGRAM.toBuffer(), new PublicKey(mint).toBuffer()],
      METAPLEX_PROGRAM,
    )[0].toBase58();
  } catch {
    return null;
  }
}

async function onchainMintFallback(mint: string) {
  try {
    const pda = metaplexPda(mint);
    const [parsedRes, rawRes] = await Promise.all([
      rpc<{ value: { owner?: string; data?: { parsed?: { type?: string; info?: { decimals?: number; supply?: string; mintAuthority?: string | null; freezeAuthority?: string | null } } } } | null }>(
        "getAccountInfo",
        [mint, { encoding: "jsonParsed", commitment: "confirmed" }],
        2500,
      ).catch(() => null),
      rpc<{ value: ({ data: [string, string] } | null)[] }>(
        "getMultipleAccounts",
        [pda ? [mint, pda] : [mint], { encoding: "base64", commitment: "confirmed" }],
        2500,
      ).catch(() => null),
    ]);
    const val = parsedRes?.value;
    if (!val || (val.owner !== TOKEN_SPL && val.owner !== TOKEN_2022)) return null;
    const info = val.data?.parsed?.info;
    if (!info || typeof info.decimals !== "number") return null;
    const mintRaw = rawRes?.value?.[0]?.data?.[0] ? Buffer.from(rawRes.value[0].data[0], "base64") : null;
    const metaRaw = rawRes?.value?.[1]?.data?.[0] ? Buffer.from(rawRes.value[1].data[0], "base64") : null;
    const parsedMeta = (mintRaw && parseMintMeta(mintRaw)) || (metaRaw && parseMetaplexMeta(metaRaw)) || null;
    const symbol = (parsedMeta?.symbol || mint.slice(0, 6)).trim();
    const name = (parsedMeta?.name || symbol).trim();
    if (parsedMeta?.uri) rememberIcon(mint, parsedMeta.uri);
    return {
      mint,
      name,
      symbol,
      icon: `/api/tokens/icon/${mint}`,
      decimals: info.decimals,
      dev: null,
      launchpad: null,
      program: val.owner === TOKEN_2022 ? "token-2022" : "spl",
      createdAt: null,
      graduatedAt: null,
      graduatedPool: null,
      price: null,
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
      buyUsd1h: null,
      sellUsd1h: null,
      buys1h: 0,
      sells1h: 0,
      traders1h: 0,
      dev_pct: null,
      top10_pct: null,
      mintRenounced: info.mintAuthority == null,
      freezeRenounced: info.freezeAuthority == null,
      organic: null,
      verified: false,
      risk: 0,
      flags: [],
      socials: {},
    };
  } catch {
    return null;
  }
}

export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("token:" + clientIp(req), 2, 6, 40)) return Response.json({ error: "rate limited" }, { status: 429 });
  const { mint } = await ctx.params;
  if (!MINT_RE.test(mint)) return Response.json({ error: "bad mint" }, { status: 400 });

  // Tier 1: Local registry + Jupiter lookup
  const r = await tokenLookup(mint).catch(() => ({ token: null, busy: true }));
  if (r.token) {
    return Response.json(r.token, { headers: { "cache-control": "no-store" } });
  }

  // Tier 2: CoinGecko Pro onchain token lookup (500 req/min, immune to Jupiter 429)
  const cg = await cgTokenDetail(mint).catch(() => null);
  if (cg) {
    if (cg.iconUrl) rememberIcon(mint, cg.iconUrl);
    if (cg.pool) rememberLaunchPool(mint, cg.pool);
    // Enrich mint/freeze authority + program directly from 1ms local RPC in parallel
    const chain = await onchainMintFallback(mint).catch(() => null);
    return Response.json(
      {
        mint,
        name: cg.name,
        symbol: cg.symbol,
        icon: `/api/tokens/icon/${mint}`,
        decimals: cg.decimals,
        dev: null,
        launchpad: cg.dex,
        program: chain?.program || "spl",
        createdAt: cg.createdAt,
        graduatedAt: null,
        graduatedPool: cg.pool,
        price: cg.price,
        mcap: cg.mcap,
        fdv: cg.fdv,
        liquidity: cg.liquidity,
        holders: null,
        change5m: cg.change5m,
        change1h: cg.change1h,
        change24h: cg.change24h,
        vol5m: cg.vol5m,
        vol1h: cg.vol1h,
        vol24h: cg.vol24h,
        buyUsd1h: null,
        sellUsd1h: null,
        buys1h: cg.buys1h,
        sells1h: cg.sells1h,
        traders1h: 0,
        dev_pct: null,
        top10_pct: null,
        mintRenounced: chain?.mintRenounced ?? null,
        freezeRenounced: chain?.freezeRenounced ?? null,
        organic: null,
        verified: false,
        risk: 0,
        flags: [],
        socials: {},
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  // Tier 3: Direct 1ms local Agave RPC SPL / Token-2022 + Metaplex metadata (resolves ANY valid Solana mint)
  const chainOnly = await onchainMintFallback(mint).catch(() => null);
  if (chainOnly) {
    return Response.json(chainOnly, { headers: { "cache-control": "no-store" } });
  }

  return r.busy
    ? Response.json({ error: "busy" }, { status: 503, headers: { "retry-after": "3", "cache-control": "no-store" } })
    : Response.json({ error: "not found" }, { status: 404, headers: { "cache-control": "no-store" } });
}
