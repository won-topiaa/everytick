import { PublicKey } from "@solana/web3.js";

const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const SOL = "So11111111111111111111111111111111111111112";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM = "11111111111111111111111111111111";
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const BUDGET = "ComputeBudget111111111111111111111111111111";
type Ix = { programId: string; accounts: { pubkey: string; isSigner: boolean }[]; data: string };
type SwapInstructions = { computeBudgetInstructions?: Ix[]; setupInstructions?: Ix[]; swapInstruction: Ix; cleanupInstruction?: Ix | null; otherInstructions?: Ix[] };
type Order = { inputMint: string; outputMint: string; inAmount: string; outAmount: string; otherAmountThreshold: string; slippageBps: number };

function ata(owner: string, mint: string) {
  return PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(), new PublicKey(TOKEN).toBuffer(), new PublicKey(mint).toBuffer()], ATA)[0].toBase58();
}
function routeMatches(ix: Ix, q: Order, owner: string, source: string, dest: string) {
  if (ix.programId !== JUP) return false;
  const data = Buffer.from(ix.data, "base64"), tag = data.subarray(0, 8).toString("hex");
  const a = ix.accounts.map(k => k.pubkey);
  // Jupiter RouteV2 places both amounts and slippage before the variable-length route plan.
  if (tag !== "bb64facc31c4af14" && tag !== "d19853937cfed8e9") return false;
  const shared = tag === "d19853937cfed8e9";
  const accountsMatch = shared
    ? a[1] === owner && a[2] === source && a[5] === dest && a[6] === q.inputMint && a[7] === q.outputMint && a[8] === TOKEN && a[9] === TOKEN && a[11] === JUP
    : a[0] === owner && a[1] === source && a[2] === dest && a[3] === q.inputMint && a[4] === q.outputMint && a[5] === TOKEN && a[6] === TOKEN && (a[7] === JUP || a[7] === dest) && a[9] === JUP;
  if (!accountsMatch) return false;
  const pos = shared ? 9 : 8;
  if (data.length < pos + 27 || data.readUInt32LE(pos + 18) !== 0) return false;
  const steps = data.readUInt32LE(pos + 22);
  if (steps < 1 || steps > 12) return false;
  return ix.accounts.some(k => k.isSigner && k.pubkey === owner) && !ix.accounts.some(k => k.isSigner && k.pubkey !== owner)
    && data.readBigUInt64LE(pos) === BigInt(q.inAmount) && data.readBigUInt64LE(pos + 8) === BigInt(q.outAmount)
    && data.readUInt16LE(pos + 16) === q.slippageBps && BigInt(q.otherAmountThreshold) > 0n
    && BigInt(q.outAmount) * BigInt(10000 - q.slippageBps) / 10000n >= BigInt(q.otherAmountThreshold);
}

/** Inspects all instructions supplied by the external router. Everytick adds its own quoted fee and delivery tip locally. */
export function reviewedSwap(ins: SwapInstructions, q: Order, owner: string, priorityCap: number): boolean {
  try {
    if (ins.otherInstructions?.length || q.inputMint === q.outputMint || !Number.isInteger(q.slippageBps) || q.slippageBps < 0 || q.slippageBps >= 10000) return false;
    const source = ata(owner, q.inputMint), dest = ata(owner, q.outputMint), wsol = ata(owner, SOL);
    let wrapped = 0n, price = 0n, limit = 1_400_000;
    const settings = new Set<number>();
    for (const ix of ins.computeBudgetInstructions || []) {
      const d = Buffer.from(ix.data, "base64");
      if (ix.programId !== BUDGET || ix.accounts.length || settings.has(d[0])) return false;
      settings.add(d[0]);
      if (d[0] === 2 && d.length === 5) limit = d.readUInt32LE(1);
      else if (d[0] === 3 && d.length === 9) price = d.readBigUInt64LE(1);
      else return false;
    }
    if (limit < 1 || limit > 1_400_000 || (BigInt(limit) * price + 999999n) / 1000000n > BigInt(priorityCap)) return false;
    for (const ix of ins.setupInstructions || []) {
      const a = ix.accounts.map(k => k.pubkey), d = Buffer.from(ix.data, "base64");
      if (ix.accounts.some(k => k.isSigner && k.pubkey !== owner)) return false;
      if (ix.programId === ATA.toBase58() && (d.length === 0 || (d.length === 1 && d[0] <= 1))
          && a.length === 6 && a[0] === owner && a[2] === owner && a[4] === SYSTEM && a[5] === TOKEN
          && ((a[3] === q.inputMint && a[1] === source) || (a[3] === q.outputMint && a[1] === dest))) continue;
      if (q.inputMint === SOL && ix.programId === SYSTEM && a.length === 2 && a[0] === owner && a[1] === wsol && d.length === 12 && d.readUInt32LE(0) === 2) {
        wrapped += d.readBigUInt64LE(4); continue;
      }
      if (ix.programId === TOKEN && a.length === 1 && a[0] === wsol && d.length === 1 && d[0] === 17) continue;
      return false;
    }
    if (wrapped > BigInt(q.inAmount)) return false;
    const close = ins.cleanupInstruction;
    if (close && !(close.programId === TOKEN && close.data === "CQ==" && close.accounts.length === 3 && close.accounts[0].pubkey === wsol
      && close.accounts[1].pubkey === owner && close.accounts[2].pubkey === owner && (q.inputMint === SOL || q.outputMint === SOL))) return false;
    return routeMatches(ins.swapInstruction, q, owner, source, dest);
  } catch { return false; }
}
