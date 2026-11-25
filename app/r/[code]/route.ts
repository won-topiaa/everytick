import { TERMINAL } from "@/lib/sitemap";
import { refCookie } from "@/features/points/server/http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, context: { params: Promise<{ code: string }> }) {
  const { code } = await context.params;
  const clean = code.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16);
  // ?to= keeps a shared link pointed at what was shared (local paths only)
  const to = new URL(req.url).searchParams.get("to") || "";
  const url = /^\/[a-zA-Z0-9/_-]{0,80}$/.test(to) && !to.startsWith("//") ? to : TERMINAL;
  return new Response(null, { status: 302, headers: { location: url, "set-cookie": refCookie(clean) } });
}
