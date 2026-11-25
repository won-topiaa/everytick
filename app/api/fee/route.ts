import { builderFeeBps, phoenixReferralConfigured } from "@/features/perps/server/builder";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  if (process.env.EVERYTICK_FEE_DISABLED === "1") {
    return Response.json({ feeBps: null, disabled: true, discount: phoenixReferralConfigured() });
  }
  // What is said is what is charged. With no builder named on orders, or none registered, nothing is collected and
  // the answer is 0: until 18 Nov 2026 this fell back to 2 and the ticket showed a 0.02% that was never taken
  // (claude/phoenix-builder-fee-not-collected-2026-11-18.md). The fallback is only for a builder that is named and
  // whose account could not be read just now.
  const onChain = await builderFeeBps();
  const configured = process.env.EVERYTICK_FEE_BPS;
  const fallback = configured != null && configured !== "" ? Number(configured) : 2;
  const feeBps = onChain ?? (Number.isFinite(fallback) ? fallback : 2);
  return Response.json({ feeBps, disabled: false, discount: phoenixReferralConfigured() });
}
