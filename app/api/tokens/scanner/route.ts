import { cgScanner, type ScannerPreset } from "@/features/spot/server/coingecko";
import { rememberIcon } from "@/features/spot/server/tokens";
import { allow, clientIp } from "@/lib/server/ratelimit";

export const dynamic = "force-dynamic";
const PRESETS = new Set<ScannerPreset>(["smart", "momentum", "new_hot", "volume", "raydium_gems"]);

export async function GET(req: Request) {
  if (!allow("tscanner:" + clientIp(req), 1, 6, 24)) {
    return Response.json({ error: "rate limited" }, { status: 429 });
  }
  const rawPreset = (new URL(req.url).searchParams.get("preset") || "smart") as ScannerPreset;
  const preset: ScannerPreset = PRESETS.has(rawPreset) ? rawPreset : "smart";
  const rows = await cgScanner(preset);
  for (const r of rows) {
    if (r.iconUrl) rememberIcon(r.mint, r.iconUrl);
  }
  return Response.json(
    {
      preset,
      items: rows.map((r) => ({
        ...r,
        icon: `/api/tokens/icon/${r.mint}`,
      })),
      updatedAt: Date.now(),
    },
    { headers: { "cache-control": "public, max-age=15, stale-while-revalidate=30" } },
  );
}
