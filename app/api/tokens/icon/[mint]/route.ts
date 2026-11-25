import { icon } from "@/features/spot/server/icons";
import { iconAltFor, iconUrlFor, wantIcon } from "@/features/spot/server/tokens";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ mint: string }> }) {
  const { mint } = await ctx.params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return new Response(null, { status: 404 });
  // What we know first; then Jupiter's copy of the logo, when the first address could not be shown. A logo we do not
  // have is asked for in the background (batched, tokens.ts wantIcon), never while this request waits.
  const url = iconUrlFor(mint);
  let buf = url ? await icon(url) : null;
  const alt = buf ? null : iconAltFor(mint);
  if (!buf && alt && alt !== url) buf = await icon(alt);
  if (!buf) {
    wantIcon(mint);
    // short, so the logo appears soon after it is learned (the browser shows the token's letters meanwhile)
    return new Response(null, { status: 404, headers: { "cache-control": "public, max-age=60" } });
  }
  return new Response(new Uint8Array(buf), { headers: { "content-type": "image/webp", "cache-control": "public, max-age=604800, immutable" } });
}
