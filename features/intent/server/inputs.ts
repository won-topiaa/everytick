/**
 * What the intent solver prices with, read live: the perp venues (marks, funding, leverage, fees), the dollar yields
 * and Hylo's xSOL from Earn's book, our swap fee. Runs where Earn's book and the venues are kept warm (the worker).
 */
import { venuesBoard } from "@/features/perps/server/venues";
import { peekLive } from "../../perps/server/live";
import { ensureLiveMarkets } from "../../perps/server/marketlist";
import { ROLE } from "../../../lib/server/role";
import { earnBook } from "@/features/earn/server/lend/all";
import { FEE_BPS } from "@/features/spot/server/swap";
import type { Inputs, PerpIn, YieldIn } from "@/features/intent/model/solve";

/**
 * fees we know for the pool venues (their docs): opening or closing, as a fraction of the notional. Jupiter's is its
 * 0.06% base plus the linear price impact, which rounds up to at least 0.01% and stays there up to about $375k a trade
 * on SOL (size / tradeImpactFeeScalar); its extra impact fee only starts past a $1.5M one-minute imbalance.
 */
const POOL_FEE: Record<string, number> = { jupiter: 0.0007, gmx: 0.0007 };
const NAME: Record<string, string> = { phoenix: "Phoenix", jupiter: "Jupiter Perps", gmx: "GMX-Solana" };
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPOT: Record<string, string> = {
  SOL: "So11111111111111111111111111111111111111112",
  BTC: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
  ETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
};

export async function intentInputs(): Promise<Inputs & { solUsd: number | null }> {
  const phoenix = await ensureLiveMarkets();
  const localHub = ROLE !== "worker" ? peekLive() : null;
  const [board, book] = await Promise.all([venuesBoard().catch(() => null), earnBook().catch(() => null)]);
  const perps: PerpIn[] = phoenix.map((m) => ({ venue: "Phoenix", symbol: m.symbol, mark: m.mark ?? null, // Phoenix's funding is a percent per interval (features/perps/model/venues.ts fromPhoenix)
    fundingYear: m.funding != null ? (m.funding / 100) * (3600 / (m.fundingInterval || 3600)) * 24 * 365 : null,
    maxLeverage: m.maxLeverage ?? null, takerFee: m.takerFee ?? 0.0005, executable: true, costKnown: true, book: localHub?.books.get(m.symbol) || null }));
  for (const row of board?.rows || []) for (const q of row.quotes) {
    if (q.venue === "phoenix") continue;
    perps.push({ venue: NAME[q.venue] || q.venue, symbol: row.symbol.toUpperCase(), mark: q.mark, fundingYear: q.fundingYear, borrowYear: q.borrowYear ?? null, maxLeverage: q.maxLeverage,
      takerFee: POOL_FEE[q.venue] ?? 0.001,
      // GMX waits for the owner's builder setup; Jupiter is compared once its pool's borrow rate is read
      executable: q.venue === "jupiter", costKnown: q.venue !== "jupiter" || !!q.borrowYear, stops: false,
      ...(q.venue === "jupiter" ? { feeUpTo: 375_000 } : {}) });
  }
  const yields: YieldIn[] = [];
  for (const r of book?.reserves || []) if (r.mint === USDC && r.supplyApy > 0) yields.push({ id: "reserve:" + r.id, name: "USDC supply", venue: "Kamino", apy: r.supplyApy, tvlUsd: r.suppliedUsd, capRoomUsd: null, queue: false, peg: false });
  for (const j of book?.jup || []) if (j.mint === USDC && j.apy > 0) yields.push({ id: "jup:" + j.id, name: "USDC Earn", venue: "Jupiter Lend", apy: j.apy, tvlUsd: j.tvlUsd, capRoomUsd: null, queue: false, peg: false });
  for (const v of book?.vaults || []) if (v.mint === USDC && v.apy > 0) yields.push({ id: "vault:" + v.id, name: v.name, venue: "Kamino vault", apy: v.apy, tvlUsd: v.tvlUsd, capRoomUsd: null, queue: false, peg: false });
  // a curated vault that loops (borrows against itself to multiply its rate) does not keep the principal: not a dollar yield
  for (const v of book?.jvaults || []) if (v.mint === USDC && v.apy > 0 && v.measured && !/loop|multipl|leverag/i.test(v.strategy + " " + v.name))
    yields.push({ id: "jvault:" + v.id, name: v.name, venue: v.curator, apy: v.apy, tvlUsd: v.tvlUsd, capRoomUsd: v.capUsd > 0 ? Math.max(0, v.capUsd - v.tvlUsd) : null, queue: v.delaySecs > 0 || /queue|cooldown/i.test(v.withdrawal), peg: false });
  for (const h of book?.hylo || []) if (h.role === "earn" && (h.apy || 0) > 0 && !h.paused) yields.push({ id: "hylo:" + h.id, name: "Staked hyUSD", venue: "Hylo", apy: h.apy!, tvlUsd: h.tvlUsd, capRoomUsd: h.capUsd > 0 ? Math.max(0, h.capUsd - h.tvlUsd) : null, queue: false, peg: true });
  const x = (book?.hylo || []).find((h) => h.symbol === "xSOL");
  const xsol = x && x.leverage ? { leverage: x.leverage, costYear: x.cost || 0, paused: x.paused, capRoomUsd: x.capUsd > 0 ? Math.max(0, x.capUsd - x.tvlUsd) : null, id: x.id } : null;
  return { perps, yields, xsol, vol: {}, swapCost: FEE_BPS / 10_000 + 0.0005, spot: SPOT, solUsd: phoenix.find((m) => m.symbol === "SOL")?.mark ?? null };
}
