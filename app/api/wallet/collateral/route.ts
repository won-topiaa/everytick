import { PublicKey } from "@solana/web3.js";
import { ataOf } from "@/features/wallet/send";
import { USDC } from "@/features/wallet/model/pnl";
import { allow, clientIp } from "@/lib/server/ratelimit";
import { rpc } from "@/lib/server/rpc";
import { cachedJson } from "@/lib/server/memo";

export const dynamic = "force-dynamic";
const mint = new PublicKey(USDC);
const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
type RawAccount = { owner: string; lamports: number; data: [string, "base64"] };

// The Phoenix instructions debit the signer and its canonical USDC account.
// Both balances come from the same confirmed slot, even on a node without a token-owner index.
async function balances(owner: PublicKey) {
  const ata = ataOf(owner, mint, tokenProgram);
  const snapshot = await rpc<{ context: { slot: number }; value: (RawAccount | null)[] }>("getMultipleAccounts", [
    [owner.toBase58(), ata.toBase58()], { encoding: "base64", commitment: "confirmed" },
  ], 4500);
  if (!Array.isArray(snapshot?.value) || snapshot.value.length !== 2) throw new Error("Invalid balance snapshot");
  const [wallet, token] = snapshot.value;
  let usdc = 0;
  if (token) {
    const data = Buffer.from(token.data[0], "base64");
    if (token.owner !== tokenProgram.toBase58() || data.length < 165 || !data.subarray(0, 32).equals(mint.toBuffer()) || !data.subarray(32, 64).equals(owner.toBuffer())) throw new Error("Invalid USDC account");
    if (data[108] === 1) usdc = Number(data.readBigUInt64LE(64)) / 1e6;
  }
  return { owner: owner.toBase58(), sol: (wallet?.lamports ?? 0) / 1e9, usdc, slot: snapshot.context.slot };
}

export async function GET(req: Request) {
  if (!allow("collateral:" + clientIp(req), 1, 3, 12)) return Response.json({ error: "Balance update busy." }, { status: 429, headers: { "retry-after": "1" } });
  let owner: PublicKey;
  try { owner = new PublicKey(new URL(req.url).searchParams.get("owner") || ""); }
  catch { return Response.json({ error: "Invalid Solana address." }, { status: 400 }); }
  try { return await cachedJson("phoenix-wallet:" + owner.toBase58(), 900, () => balances(owner)); }
  catch { return Response.json({ error: "Wallet balances are temporarily unavailable." }, { status: 503, headers: { "cache-control": "no-store" } }); }
}
