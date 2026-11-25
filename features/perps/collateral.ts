/**
 * Moving USDC between a wallet and its trading account on our own venue: deposit (which opens the account on a
 * first deposit) and withdraw. The steps were written in the old shell (features/terminal/Frame.tsx); they are
 * here so that the terminal's account sheet (features/os/AccountSheet.tsx) is the same code and not a copy.
 * The wallet signs every transaction; `say` tells the trader what is being asked of them and how it ended.
 * Resolves true when the money has moved.
 */
import type { Transaction } from "@solana/web3.js";
import { prepare, signAndSend } from "@/features/perps/orders";
import { usd } from "@/lib/format";
import { sayWhy } from "@/lib/saywhy";
import { parseAmount } from "@/lib/amount";

async function accountExists(authority: string) {
  const response = await fetch("/api/live/account?light=1&fresh=1&authority=" + encodeURIComponent(authority), {
    cache: "no-store", signal: AbortSignal.timeout(10_000),
  });
  const account = response.ok ? await response.json() : null;
  if (typeof account?.exists !== "boolean") throw new Error("Could not verify your Phoenix account. Your deposit has not been sent.");
  return account.exists as boolean;
}

type Registration = {
  authority: string; signTransaction: (tx: Transaction) => Promise<Transaction>; sendRaw: (raw: Uint8Array) => Promise<string>;
  say: (title: string, body?: string) => void;
};
export async function ensurePhoenixAccount(o: Registration) {
  const { authority } = o;
  if (!(await accountExists(authority))) {
    o.say("Opening your account", "One approval, then the deposit.");
    const reg = await prepare({ kind: "register", authority });
    if (!reg.ok || !reg.tx) { o.say(sayWhy(reg.message, "Could not open an account.")); return false; }
    // the account must exist on chain before the deposit is built against it
    const signature = await signAndSend({ tx: reg.tx, signTransaction: o.signTransaction, sendRaw: o.sendRaw, cosign: async (signed) => prepare({ kind: "submit-account", authority, tx: signed }) });
    // A signed registration can settle after its HTTP response. Only advance once the account is visible.
    let registered = false;
    for (const delay of [600, 1200, 2400, 4000, 5000]) {
      await new Promise(resolve => setTimeout(resolve, delay));
      if (await accountExists(authority).catch(() => false)) { registered = true; break; }
    }
    if (!registered) {
      o.say("Checking your Phoenix registration", "The deposit has not been sent. Check activity before trying again." + (signature !== "sent" ? " Registration: " + signature : ""));
      return false;
    }
  }
  return true;
}

export async function moveCollateral(o: {
  flow: "deposit" | "withdraw"; amount: string;
  /** USDC (the account's collateral), or SOL posted as collateral (counted at its value less Phoenix's discount) */
  asset?: "USDC" | "SOL";
  /** SOL now posted as collateral, for a SOL withdrawal's check */
  solPosted?: number | null; authority: string; /** free collateral, for a withdrawal's check */ balance: number | null;
  signTransaction: (tx: Transaction) => Promise<Transaction>; sendRaw: (raw: Uint8Array) => Promise<string>; say: (title: string, body?: string) => void;
}): Promise<boolean> {
  const usdAmt = parseAmount(String(o.amount));
  if (!(usdAmt > 0)) { o.say("Enter an amount"); return false; }
  const { authority } = o;
  const sol = o.asset === "SOL";
  const what = (n: number) => (sol ? n + " SOL" : usd(n));
  try {
    if (o.flow === "withdraw" && sol) {
      if (o.solPosted != null && usdAmt > o.solPosted + 1e-9) { o.say("That is more SOL than you posted", "Posted: " + o.solPosted + " SOL"); return false; }
      const wd = await prepare({ kind: "withdraw-sol", authority, amount: usdAmt });
      if (!wd.ok || !wd.tx) { o.say(sayWhy(wd.message, "Could not prepare the withdrawal.")); return false; }
      o.say("Withdrawing", "Approve in your wallet, then it is sent.");
      await signAndSend({ tx: wd.tx, signTransaction: o.signTransaction, sendRaw: o.sendRaw });
      o.say("Withdrawn", what(usdAmt) + " is back in your wallet.");
      return true;
    }
    if (o.flow === "withdraw") {
      if (o.balance != null && usdAmt > o.balance + 1e-6) { o.say("That is more than your free collateral", "Available: " + usd(o.balance)); return false; }
      const wd = await prepare({ kind: "withdraw", authority, amount: usdAmt });
      if (!wd.ok || !wd.tx) { o.say(sayWhy(wd.message, "Could not prepare the withdrawal.")); return false; }
      o.say("Withdrawing", "Approve in your wallet, then it is sent.");
      await signAndSend({ tx: wd.tx, signTransaction: o.signTransaction, sendRaw: o.sendRaw });
      o.say("Withdrawn", usd(usdAmt) + " is back in your wallet.");
      return true;
    }
    // the light answer (our node, no history): the full one reads six of Phoenix's API pages first and made a
    // deposit wait seconds before the wallet was even asked (owner, 17 Nov)
    if (!(await ensurePhoenixAccount(o))) return false;
    const dep = await prepare({ kind: sol ? "deposit-sol" : "deposit", authority, amount: usdAmt });
    if (!dep.ok || !dep.tx) { o.say(sayWhy(dep.message, "Could not prepare the deposit.")); return false; }
    o.say("Depositing", "Approve in your wallet, then it is sent.");
    await signAndSend({ tx: dep.tx, signTransaction: o.signTransaction, sendRaw: o.sendRaw });
    o.say("Deposited", what(usdAmt) + (sol ? " is posted as collateral." : " is in your trading account."));
    return true;
  } catch (e) {
    o.say(sayWhy(e, "It was not sent."));
    return false;
  }
}
