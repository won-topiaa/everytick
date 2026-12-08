import { earnBook } from "@/features/earn/server/lend/all";
export const dynamic = "force-dynamic";
/** Lending market assets, Earn vaults, Jupiter Lend's Earn pools, Jupiter's curated vaults and stake pools, with their current rates. */
export async function GET() {
  try { const b = await earnBook(); if (!b.reserves.length && !b.vaults.length && !b.hylo?.length && !b.jup.length && !b.jvaults.length && !b.stake.length) throw new Error("no source answered"); return Response.json(b, { headers: { "cache-control": "public, max-age=20" } }); }
  catch (e) { return Response.json({ reserves: [], vaults: [], jup: [], jvaults: [], stake: [], hylo: [], at: 0, error: String((e as Error).message).slice(0, 160) }, { status: 503, headers: { "cache-control": "no-store" } }); }
}
