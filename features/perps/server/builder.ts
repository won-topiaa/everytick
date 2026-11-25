import { flight } from "@ellipsis-labs/rise";

export function builderPubkey() {
  const key = process.env.EVERYTICK_BUILDER_PUBKEY || "";
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(key) ? key : "";
}

export function phoenixReferralConfigured() {
  return (process.env.EVERYTICK_PHOENIX_REFERRAL_CODE || "").trim().length > 0;
}

let cache: { at: number; feeBps: number | null } | null = null;

/**
 * The rate is whatever the builder account stores. Nothing here picks a number.
 * 0: nothing is charged, and that is known (no builder is named on orders, or the one named is not registered or not
 * active). null: a builder is named and its account could not be read just now.
 */
export async function builderFeeBps() {
  const authority = builderPubkey();
  if (!authority) return 0;
  if (cache && Date.now() - cache.at < 30_000) return cache.feeBps;
  const rpc = (process.env.SOLANA_RPC || "https://api.mainnet.solana.com").split(",")[0].trim();
  try {
    const address = await flight.getFlightBuilderStateAddress(authority as never);
    const response = await fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, { encoding: "base64" }] }),
      signal: AbortSignal.timeout(8000),
    });
    const body = await response.json();
    const raw = body?.result?.value?.data?.[0];
    if (body?.error || !body?.result) return null;              // the node did not answer: unknown
    if (!raw) {                                                   // answered: there is no such account
      cache = { at: Date.now(), feeBps: 0 };
      return 0;
    }
    const state = flight.decodeBuilderState(Buffer.from(raw, "base64"));
    const feeBps = state.isActive ? Number(state.feeBps) : 0;
    cache = { at: Date.now(), feeBps };
    return feeBps;
  } catch {
    return null;
  }
}
