import { riskPass } from "@/features/workspace/tokencols";
import { catalogTokens } from "@/features/spot/server/tokens";
import { isExplorerTab, isSortKey } from "@/features/spot/model/explorer";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!allow("tokens-catalog:" + clientIp(req), 4, 16, 30)) {
    return Response.json({ error: "rate limited" }, { status: 429 });
  }
  const sp = new URL(req.url).searchParams;
  const rawCat = sp.get("cat");
  const rawSort = sp.get("sort");
  const cat = isExplorerTab(rawCat) ? rawCat : "all";
  const sort = isSortKey(rawSort) ? rawSort : undefined;
  const dir = sp.get("dir") === "asc" ? "asc" : "desc";
  const risk = riskPass(sp.get("risk"));
  const pad = sp.get("pad") || null;
  const q = (sp.get("q") || "").slice(0, 128);
  const offset = Number(sp.get("offset") || "0") || 0;
  const limit = Number(sp.get("limit") || "80") || 80;
  return Response.json(
    catalogTokens({ cat, sort, dir, risk, pad, q, offset, limit }),
    { headers: { "cache-control": "public, max-age=5" } },
  );
}
