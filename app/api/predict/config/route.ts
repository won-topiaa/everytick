/**
 * What the Predict block adds to an order (features/predict/api.ts): our wallet as Jupiter's integrator and our
 * fee in basis points. Kept low on purpose (owner, 17 Nov: "the cheap side"): Polymarket lets an app take up to
 * 1% and Jupiter already charges as much as the venue; 0.2% unless PREDICT_FEE_BPS says otherwise, capped at 1%.
 */
export const dynamic = "force-dynamic";
export function GET() {
  const integrator = (process.env.PREDICT_INTEGRATOR_PUBKEY || process.env.SWAP_TREASURY_PUBKEY || "").trim();
  const bps = Math.max(0, Math.min(100, Math.round(Number(process.env.PREDICT_FEE_BPS ?? 20)) || 0));
  const ok = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(integrator) && bps > 0;
  return Response.json(ok ? { integrator, feeBps: bps } : { integrator: null, feeBps: 0 }, { headers: { "cache-control": "public, max-age=300" } });
}
