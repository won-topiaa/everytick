import { alphaRefuse } from "@/features/points/server/alphapass";
import {
  buildMultiPoolAtomicClose,
  buildMultiPoolAtomicOpen,
  listMultiPoolAtomicMarkets,
} from "@/features/earn/server/multipool";
import { buildP0CollateralTx } from "@/features/earn/server/p0multiply";
import type { LendingPoolVenue } from "@/features/earn/model/lend-router";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";

export const dynamic = "force-dynamic";
const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function GET(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  if (!allow("multiply-get:" + clientIp(req), 1, 15, 45)) {
    return Response.json({ error: "rate limited" }, { status: 429 });
  }
  try {
    const markets = await listMultiPoolAtomicMarkets();
    return Response.json({ markets, at: Date.now() }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: String((e as Error).message || "Atomic margin markets unavailable.") }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const ip = clientIp(req);
  if (!allow("multiply-post:" + ip, 1, 6, 20)) {
    return Response.json({ ok: false, message: "Too many atomic multiply requests. Wait a moment." }, { status: 429 });
  }
  const input = await readObjectBody<{
    action?: "open" | "close" | "p0-deposit" | "p0-withdraw";
    protocol?: LendingPoolVenue;
    wallet?: string;
    reserveId?: string;
    bankAddress?: string;
    mint?: string;
    collReserveId?: string;
    debtReserveId?: string;
    accountAddress?: string;
    vaultId?: number;
    positionId?: number;
    side?: "long" | "short";
    marginUsd?: number;
    amountUi?: number;
    withdrawAll?: boolean;
    leverage?: number;
    slippageBps?: number;
  }>(req, 8192);
  if (!input.ok) return Response.json({ ok: false, message: "Invalid request." }, { status: input.status });

  const b = input.value;
  const wallet = String(b.wallet || "");
  if (!KEY.test(wallet)) return Response.json({ ok: false, message: "Connect a wallet first." }, { status: 400 });

  try {
    if (b.action === "p0-deposit" || b.action === "p0-withdraw") {
      const bankAddress = typeof b.bankAddress === "string" && KEY.test(b.bankAddress) ? b.bankAddress : undefined;
      const mint = typeof b.mint === "string" && KEY.test(b.mint) ? b.mint : undefined;
      const accountAddress = typeof b.accountAddress === "string" && KEY.test(b.accountAddress) ? b.accountAddress : undefined;
      if (!bankAddress && !mint) {
        return Response.json({ ok: false, message: "Collateral bank or token mint is required." }, { status: 400 });
      }
      const out = await buildP0CollateralTx({
        wallet,
        action: b.action === "p0-deposit" ? "deposit" : "withdraw",
        bankAddress,
        mint,
        amountUi: Number(b.amountUi || 0),
        withdrawAll: Boolean(b.withdrawAll),
        accountAddress,
      });
      return Response.json(out, { status: out.ok ? 200 : 400, headers: { "cache-control": "no-store" } });
    }

    if (b.action === "close") {
      const protocol: LendingPoolVenue = b.protocol === "juplend" || b.protocol === "save" || b.protocol === "p0" ? b.protocol : "kamino";
      if (protocol === "juplend") {
        const vaultId = Number(b.vaultId);
        const positionId = Number(b.positionId);
        if (!Number.isInteger(vaultId) || vaultId <= 0 || !Number.isInteger(positionId) || positionId <= 0) {
          return Response.json({ ok: false, message: "Vault ID and position ID are required." }, { status: 400 });
        }
        const out = await buildMultiPoolAtomicClose({ wallet, protocol, vaultId, positionId, slippageBps: b.slippageBps });
        return Response.json(out, { status: out.ok ? 200 : 400, headers: { "cache-control": "no-store" } });
      }
      const collReserveId = String(b.collReserveId || "");
      const debtReserveId = String(b.debtReserveId || "");
      const accountAddress = typeof b.accountAddress === "string" && KEY.test(b.accountAddress) ? b.accountAddress : undefined;
      if (!KEY.test(collReserveId) || !KEY.test(debtReserveId)) {
        return Response.json({ ok: false, message: "Collateral and debt reserve IDs are required." }, { status: 400 });
      }
      const out = await buildMultiPoolAtomicClose({ wallet, protocol, collReserveId, debtReserveId, accountAddress, slippageBps: b.slippageBps });
      return Response.json(out, { status: out.ok ? 200 : 400, headers: { "cache-control": "no-store" } });
    }

    const reserveId = String(b.reserveId || "");
    const mint = typeof b.mint === "string" && KEY.test(b.mint) ? b.mint : undefined;
    if (!KEY.test(reserveId) && !mint) return Response.json({ ok: false, message: "Choose a reserve market." }, { status: 400 });
    const side = b.side === "short" ? "short" : "long";
    const out = await buildMultiPoolAtomicOpen({
      wallet,
      reserveId: KEY.test(reserveId) ? reserveId : "",
      mint,
      side,
      marginUsd: Number(b.marginUsd || 0),
      leverage: Number(b.leverage || 2),
      slippageBps: b.slippageBps,
    });
    return Response.json(out, { status: out.ok ? 200 : 400, headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ ok: false, message: String((e as Error).message || "Could not prepare atomic multiply transaction.") }, { status: 502 });
  }
}
