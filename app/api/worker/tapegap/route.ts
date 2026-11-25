import { tapeFillGapForTest } from "@/features/spot/server/tokentape";
export const dynamic = "force-dynamic";
/** Local check of the gap reading; off unless TAPE_GAP_TEST=1. */
export async function GET(req: Request) {
  if (process.env.TAPE_GAP_TEST !== "1") return new Response("off", { status: 404 });
  const since = Number(new URL(req.url).searchParams.get("since")) || Date.now() - 120_000;
  return Response.json(await tapeFillGapForTest(since));
}
