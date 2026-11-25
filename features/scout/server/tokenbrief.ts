/**
 * One token's audit as the model reads it: our own chain analysis first, then the market figures. Used by the
 * token verdict (the token page and blocks) and by the same verdict asked for in the bar.
 */
import "server-only";
import type { Token } from "@/features/spot/server/tokens";
import type { IntelReport } from "@/features/scout/server/intel";

/** The facts of our own analysis, as numbers and our own sentences — nothing here is text written by the token's creator. */
function behind(r: IntelReport | null) {
  if (!r?.verdict) return undefined;
  const i = r.intel?.coverage === "launch" ? r.intel : null;
  return {
    kind: r.verdict.kind, why: r.verdict.basis.slice(0, 3),
    insidersHoldPct: i ? i.insiders.nowPct : null, insidersTookPct: i ? i.insiders.boughtPct : null, insiderWallets: i ? i.insiders.wallets : null, insidersSoldOut: i ? i.insiders.soldOut : null,
    deployer: i ? { tookAtLaunchPct: i.dev.boughtPct, acquiredLaterPct: i.dev.laterPct, soldPct: i.dev.soldPct, movedToWalletsPct: i.dev.movedPct, inPoolOrLockPct: i.dev.programPct, canPullFromOwnPoolPct: i.dev.poolPct, pulledBackFromOwnPoolPct: i.dev.pulledPct, dustAirdropWallets: i.dev.airdropWallets, holdsPct: i.dev.nowPct } : null,
    launchBlock: i ? { buyers: i.launch.sameSlotBuyers, pct: i.launch.sameSlotPct } : null,
    linkedGroups: i ? i.clusters.filter((c) => c.id !== "dev" && c.wallets.length > 1).map((c) => ({ wallets: c.wallets.length, holdPct: c.nowPct })) : null,
    findings: r.verdict.flags.map((f) => f.level + ": " + f.text),
  };
}

export function tokenBrief(t: Token, r: IntelReport | null) {
  return JSON.stringify({
    whoIsBehind: behind(r),
    symbol: t.symbol, name: t.name, launchpad: t.launchpad, ageMinutes: t.createdAt ? Math.round((Date.now() - t.createdAt) / 60000) : null, graduated: !!t.graduatedAt,
    mcapUsd: t.mcap, liquidityUsd: t.liquidity, holders: t.holders, bondingCurvePct: t.curve != null ? Math.round(t.curve * 100) : null,
    change5mPct: t.change5m, change1hPct: t.change1h, vol5mUsd: Math.round(t.vol5m), vol1hUsd: Math.round(t.vol1h), buys1h: t.buys1h, sells1h: t.sells1h, traders1h: t.traders1h, netBuyers5m: t.netBuyers5m,
    organicScore: t.organic, devHoldsPct: t.dev_pct, top10Pct: t.top10_pct, mintRenounced: t.mintRenounced, freezeRenounced: t.freezeRenounced,
    deployerLaunches: t.devMints, deployerGraduations: t.devMigrations, socials: Object.keys(t.socials).filter((k) => (t.socials as Record<string, string | undefined>)[k]),
    riskScore: t.risk, flags: t.flags.map((f) => f.text),
  });
}
