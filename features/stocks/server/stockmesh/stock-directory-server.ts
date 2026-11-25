// Stand-in for xtxc's directory module: everytick has no pinned legacy manifest, so the one function the execution
// code imports from it is never reached (it is only asked when SKEW_STOCKLANA_LEGACY_MANIFEST_SHA256 is set).
export async function loadQuoteManifest(_pin: string): Promise<{ instrument: string; mint: string; decimals: number; executionProductId: string; issuer: string; symbol: string }[]> {
  void _pin;
  throw new Error("No pinned legacy manifest on everytick.");
}
