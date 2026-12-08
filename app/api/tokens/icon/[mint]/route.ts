import { readFile } from "fs/promises";
import path from "path";
import { PublicKey } from "@solana/web3.js";
import { parseMetaplexMeta, parseMintMeta } from "@/features/spot/model/mintmeta";
import { icon, mintIconCached, saveMintIconCache } from "@/features/spot/server/icons";
import { iconAltFor, iconUrlFor, rememberIcon, tokenKnown, wantIcon } from "@/features/spot/server/tokens";
import { knownTokenMeta } from "@/lib/known-tokens";
import { rpc } from "@/lib/server/rpc";
import { allow, clientIp } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const METAPLEX_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const discoveryInflight = new Map<string, Promise<Buffer | null>>();
const discoveryNegative = new Map<string, number>();
const DISCOVERY_NEG_TTL_MS = 15 * 60_000;
const MONOGRAM_ACCENTS = ["#38bdf8", "#34d399", "#a78bfa", "#f59e0b", "#fb7185", "#2dd4bf", "#60a5fa", "#c084fc"];

const XML_ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "\u0027": "&#39;" };
function escapeXml(s: string): string {
  return s.replace(/[&<>"\u0027]/g, (ch) => XML_ESC[ch] || ch);
}

function fallbackMonogramSvg(mint: string, symbol?: string | null): string {
  const clean = (symbol || "").replace(/[^A-Za-z0-9$]/g, "").slice(0, 2).toUpperCase() || mint.slice(0, 2).toUpperCase();
  let h = 0;
  for (let i = 0; i < mint.length; i++) h = ((h << 5) - h + mint.charCodeAt(i)) | 0;
  const accent = MONOGRAM_ACCENTS[Math.abs(h) % MONOGRAM_ACCENTS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#121622"/><rect x="1.5" y="1.5" width="61" height="61" rx="12.5" fill="none" stroke="${accent}" stroke-opacity="0.34" stroke-width="2"/><text x="32" y="39" text-anchor="middle" fill="#e2e8f0" font-family="ui-sans-serif,system-ui,-apple-system,sans-serif" font-size="22" font-weight="700" letter-spacing="0.5">${escapeXml(clean)}</text></svg>`;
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

async function discoverMintIcon(mint: string): Promise<Buffer | null> {
  const negAt = discoveryNegative.get(mint);
  if (negAt && Date.now() - negAt < DISCOVERY_NEG_TTL_MS) return null;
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
      if (discoveryNegative.size >= 4000) {
        const oldest = discoveryNegative.keys().next().value;
        if (oldest) discoveryNegative.delete(oldest);
      }
      discoveryNegative.set(mint, Date.now());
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
  const label = known?.symbol || tokenKnown(mint)?.symbol || null;
  return new Response(fallbackMonogramSvg(mint, label), {
    status: 200,
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "public, max-age=900",
      "x-icon-fallback": "1",
    },
  });
}
