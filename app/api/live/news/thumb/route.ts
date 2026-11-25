import { readThumb, readWide } from "@/features/asset/server/news";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!/^[a-f0-9]{16,32}$/.test(id)) return new Response(null, { status: 404 });
  if (new URL(req.url).searchParams.get("w")) {
    const wide = await readWide(id);
    if (wide) return new Response(new Uint8Array(wide), { headers: { "content-type": "image/webp", "cache-control": "public, max-age=604800, immutable" } });
  }
  const hit = await readThumb(id);
  if (!hit) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(hit.buf), {
    headers: { "content-type": hit.type, "cache-control": "public, max-age=604800, immutable" },
  });
}
