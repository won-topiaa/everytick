import { readFile } from "fs/promises";
import path from "path";
import { PublicKey } from "@solana/web3.js";
import { parseMetaplexMeta, parseMintMeta } from "@/features/spot/model/mintmeta";
import { icon, mintIconCached, saveMintIconCache } from "@/features/spot/server/icons";
import { iconAltFor, iconUrlFor, rememberIcon, wantIcon } from "@/features/spot/server/tokens";
import { knownTokenMeta } from "@/lib/known-tokens";
import { rpc } from "@/lib/server/rpc";
import { allow, clientIp } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const METAPLEX_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const discoveryInflight = new Map<string, Promise<Buffer | null>>();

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

async function discoverMintIcon(mint: string): Promise<Buffer | null> {
  const running = discoveryInflight.get(mint);
  if (running) return running;
  if (discoveryInflight.size >= 160) return null;
  const job = (async (): Promise<Buffer | null> => {
    try {
      // 1. Fast DexScreener CDN check (covers virtually all DEX-traded Solana tokens without API rate budget)
      const dsUrl = "https://dd.dexscreener.com/ds-data/tokens/solana/" + mint + ".png";
      const dsBuf = await icon(dsUrl);
      if (dsBuf) {
        rememberIcon(mint, dsUrl);
        await saveMintIconCache(mint, dsBuf);
        return dsBuf;
      }

      // 2. Local 1ms Agave RPC on-chain metadata (Token-2022 TokenMetadata extension + Metaplex Metadata PDA)
      const pda = metaplexPda(mint);
      const keys = pda ? [mint, pda] : [mint];
      const infos = await rpc<{ value: ({ data: [string, string] } | null)[] }>(
        "getMultipleAccounts",
        [keys, { encoding: "base64", commitment: "confirmed" }],
        3000,
      ).catch(() => null);
      const mintRaw = infos?.value?.[0]?.data?.[0] ? Buffer.from(infos.value[0].data[0], "base64") : null;
      const metaRaw = infos?.value?.[1]?.data?.[0] ? Buffer.from(infos.value[1].data[0], "base64") : null;
      const uri = (mintRaw && parseMintMeta(mintRaw)?.uri) || (metaRaw && parseMetaplexMeta(metaRaw)?.uri) || null;
      if (uri) {
        const chainBuf = await icon(uri);
        if (chainBuf) {
          rememberIcon(mint, uri);
          await saveMintIconCache(mint, chainBuf);
          return chainBuf;
        }
      }
      return null;
    } finally {
      discoveryInflight.delete(mint);
    }
  })();
  discoveryInflight.set(mint, job);
  return job;
}

export async function GET(req: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!allow("ticon:" + clientIp(req), 1, 40, 160)) return new Response("rate limited", { status: 429 });
  const { mint } = await ctx.params;
  if (!MINT_RE.test(mint)) return new Response(null, { status: 404, headers: { "cache-control": "private, no-store" } });

  const known = knownTokenMeta(mint);
  if (known?.localIcon) {
    try {
      const diskPath = path.join(process.cwd(), "public", known.localIcon.replace(/^\/+/, ""));
      const raw = await readFile(diskPath);
      const ct = known.localIcon.endsWith(".svg")
        ? "image/svg+xml"
        : known.localIcon.endsWith(".webp")
          ? "image/webp"
          : "image/png";
      return new Response(new Uint8Array(raw), {
        headers: { "content-type": ct, "cache-control": "public, max-age=604800, immutable" },
      });
    } catch { /* fall through */ }
  }

  const sharedDisk = await mintIconCached(mint);
  if (sharedDisk) {
    return new Response(new Uint8Array(sharedDisk), {
      headers: { "content-type": "image/webp", "cache-control": "public, max-age=604800, immutable" },
    });
  }

  const url = iconUrlFor(mint) || known?.upstreamIcon || null;
  let buf = url ? await icon(url) : null;
  const alt = buf ? null : iconAltFor(mint);
  if (!buf && alt && alt !== url) buf = await icon(alt);
  if (buf) {
    void saveMintIconCache(mint, buf);
    return new Response(new Uint8Array(buf), {
      headers: { "content-type": "image/webp", "cache-control": "public, max-age=604800, immutable" },
    });
  }

  const discovered = await discoverMintIcon(mint);
  if (discovered) {
    return new Response(new Uint8Array(discovered), {
      headers: { "content-type": "image/webp", "cache-control": "public, max-age=604800, immutable" },
    });
  }

  wantIcon(mint);
  return new Response(null, { status: 404, headers: { "cache-control": "private, no-store" } });
}
