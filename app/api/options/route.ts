import { snapshot } from "@/features/asset/server/options";
import { matchSymbol } from "@/features/perps/server/live";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!allow("opt:" + clientIp(req), 1, 10, 40)) return Response.json({ error: "slow down" }, { status: 429 });
  const u = new URL(req.url);
  // a tokenized share is asked about as its company: NVDAx, KOon → NVDA, KO (the issuers' suffixes are lower case;
  // a ticker that only ends in X, like CVX, is all capitals and is left alone)
  const asked = u.searchParams.get("symbol") || "";
  const share = /^([A-Z][A-Z0-9]{0,4})(x|on)$/.exec(asked);
  const symbol = share ? share[1] : matchSymbol(asked);
  const scopeRaw = u.searchParams.get("scope") || "";
  const scope = /^\d{4}-\d{2}-\d{2}$/.test(scopeRaw) ? scopeRaw : null;
  try {
    const snap = await snapshot(symbol, scope);
    if ("error" in snap) {
      if (snap.temporary) return Response.json(snap, { status: 503, headers: { "cache-control": "no-store", "retry-after": "20" } });
      return Response.json(snap, { status: 404, headers: { "cache-control": "public, max-age=300" } });
    }
    return Response.json(snap, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: "options unavailable", symbol }, { status: 503 });
  }
}
