import { LAUNCHLAB, poolFromInit } from "./launchlab.ts";
import { BONK_PLATFORMS, MOONSHOT_PARTNER, STONK_PLATFORMS, suffixOrigin } from "./tokenpads.ts";

const DBC = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
export const LAUNCHPADS: Record<string, string> = {
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": "pump.fun",
  "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA": "pumpswap",
  [LAUNCHLAB]: "raydium-launchlab",
  [DBC]: "met-dbc",
  "BSfD6SHZigAfDWSjzD5Q41jw8LmKwtmjskPH9XW1mrRZ": "moonshot",
};
// Initialize variants from the Raydium LaunchLab SDK and Meteora DBC IDL.
const rayInit = new Set(["afaf6d1f0d989bed", "4399af27da102620", "25be7ede2c9aab11"]);
const dbcInit = new Set(["8c55d7b06636684f", "a976334e916edc9b", "b60de9b12a918702"]);
type Instruction = { programIdIndex: number; accounts: Uint8Array; data: Uint8Array };

export function originOfMint(keys: string[], instructions: Instruction[], mintIndex: number): { launchpad: string; pool?: string } | null {
  const mint = keys[mintIndex];
  const fallback = new Set<string>();
  for (const ix of instructions) {
    const program = keys[ix.programIdIndex];
    if (!Object.hasOwn(LAUNCHPADS, program) || !ix.accounts.includes(mintIndex)) continue;
    if (program === LAUNCHLAB || program === DBC) {
      const tag = Buffer.from(ix.data.subarray(0, 8)).toString("hex");
      if (program === DBC && dbcInit.has(tag) && ix.accounts[3] === mintIndex) {
        const config = keys[ix.accounts[0]];
        const pad = config === MOONSHOT_PARTNER ? "moonshot" : suffixOrigin(mint, "met-dbc") || "met-dbc";
        return { launchpad: pad };
      }
      if (program === LAUNCHLAB && rayInit.has(tag)) {
        const acc = Array.from(ix.accounts, index => keys[index]);
        const hit = poolFromInit(acc, mint);
        if (hit) {
          const platform = acc[3];
          const pad = STONK_PLATFORMS.has(platform)
            ? "stonkfun"
            : BONK_PLATFORMS.has(platform)
              ? "letsbonk.fun"
              : suffixOrigin(mint, "raydium-launchlab") || "raydium-launchlab";
          return { launchpad: pad, pool: hit.pool };
        }
      }
    } else fallback.add(LAUNCHPADS[program]);
  }
  if (fallback.size === 1) return { launchpad: [...fallback][0] };
  return null;
}
