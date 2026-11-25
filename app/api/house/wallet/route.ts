import { houseWallet } from "@/features/house/server/house";
export const dynamic = "force-dynamic";
/** One wallet's fees paid to everytick and its season 1 points (features/house). Public, like the house. */
export async function GET(req: Request) {
  const w = new URL(req.url).searchParams.get("w") || "";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w)) return Response.json({ error: "That is not a Solana address." }, { status: 400 });
  try { return Response.json(houseWallet(w), { headers: { "cache-control": "public, max-age=0, s-maxage=10" } }); }
  catch { return Response.json({ error: "The house figures are not answering right now." }, { status: 503 }); }
}
