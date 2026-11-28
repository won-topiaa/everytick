/**
 * Moving USDC or SOL between Spot Wallet and Perps Margin: deposit (activating the margin account automatically on
 * first deposit) and withdraw. Every transaction is signed directly by the trader's wallet.
 */
import type { Transaction } from "@solana/web3.js";
import { prepare, signAndSend } from "@/features/perps/orders";
import { usd } from "@/lib/format";
import { sayWhy } from "@/lib/saywhy";
import { parseAmount } from "@/lib/amount";
import { playSound } from "@/lib/sound";

async function accountExists(authority: string) {
  const response = await fetch("/api/live/account?light=1&fresh=1&authority=" + encodeURIComponent(authority), {
    cache: "no-store", signal: AbortSignal.timeout(10_000),
  });
  const account = response.ok ? await response.json() : null;
  if (typeof account?.exists !== "boolean") throw new Error("Could not verify your Margin account. Try again.");
  return account.exists as boolean;
}

type Registration = {
  authority: string;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
  sendRaw: (raw: Uint8Array) => Promise<string>;
  say: (title: string, body?: string) => void;
};

export async function ensurePhoenixAccount(o: Registration) {
  const { authority } = o;
  if (!(await accountExists(authority))) {
    o.say("Activating Margin account", "Approve once in your wallet to enable margin trading.");
    const reg = await prepare({ kind: "register", authority });
    if (!reg.ok || !reg.tx) { o.say(sayWhy(reg.message, "Could not activate Margin account.")); return false; }
    const signature = await signAndSend({
      tx: reg.tx,
      signTransaction: o.signTransaction,
      sendRaw: o.sendRaw,
      cosign: async (signed) => prepare({ kind: "submit-account", authority, tx: signed }),
    });
    let registered = false;
    for (const delay of [500, 1000, 2000, 3500, 5000]) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (await accountExists(authority).catch(() => false)) { registered = true; break; }
    }
    if (!registered) {
      o.say("Margin activation pending", "Try again in a moment." + (signature !== "sent" ? " Tx: " + signature : ""));
      return false;
    }
  }
  return true;
}

export async function moveCollateral(o: {
  flow: "deposit" | "withdraw";
  amount: string;
  asset?: "USDC" | "SOL";
  solPosted?: number | null;
  authority: string;
  balance: number | null;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
  sendRaw: (raw: Uint8Array) => Promise<string>;
  say: (title: string, body?: string) => void;
  silentToast?: boolean;
}): Promise<boolean> {
  const usdAmt = parseAmount(String(o.amount));
  if (!(usdAmt > 0)) { o.say("Enter an amount"); return false; }
  const { authority } = o;
  const sol = o.asset === "SOL";
  const what = (n: number) => (sol ? n + " SOL" : usd(n));
  const notifyDone = (title: string, body: string) => {
    o.say(title, body);
    if (!o.silentToast && typeof window !== "undefined") {
      playSound("fill");
      window.dispatchEvent(new CustomEvent("et-toast", { detail: { title, body, tone: "ok" } }));
    }
  };
  try {
    if (o.flow === "withdraw" && sol) {
      if (o.solPosted != null && usdAmt > o.solPosted + 1e-9) {
        o.say("Exceeds available SOL", "Available: " + o.solPosted + " SOL");
        return false;
      }
      const wd = await prepare({ kind: "withdraw-sol", authority, amount: usdAmt });
      if (!wd.ok || !wd.tx) { o.say(sayWhy(wd.message, "Could not prepare withdrawal.")); return false; }
      o.say("Approve in your wallet", "Moving " + what(usdAmt) + " to Spot Wallet.");
      await signAndSend({ tx: wd.tx, signTransaction: o.signTransaction, sendRaw: o.sendRaw });
      notifyDone("Transfer complete", what(usdAmt) + " moved to Spot Wallet.");
      return true;
    }
    if (o.flow === "withdraw") {
      if (o.balance != null && usdAmt > o.balance + 1e-6) {
        o.say("Exceeds available margin", "Available: " + usd(o.balance));
        return false;
      }
      const wd = await prepare({ kind: "withdraw", authority, amount: usdAmt });
      if (!wd.ok || !wd.tx) { o.say(sayWhy(wd.message, "Could not prepare withdrawal.")); return false; }
      o.say("Approve in your wallet", "Moving " + usd(usdAmt) + " to Spot Wallet.");
      await signAndSend({ tx: wd.tx, signTransaction: o.signTransaction, sendRaw: o.sendRaw });
      notifyDone("Transfer complete", usd(usdAmt) + " moved to Spot Wallet.");
      return true;
    }
    if (!(await ensurePhoenixAccount(o))) return false;
    const dep = await prepare({ kind: sol ? "deposit-sol" : "deposit", authority, amount: usdAmt });
    if (!dep.ok || !dep.tx) { o.say(sayWhy(dep.message, "Could not prepare transfer.")); return false; }
    o.say("Approve in your wallet", "Moving " + what(usdAmt) + " to Perps Margin.");
    await signAndSend({ tx: dep.tx, signTransaction: o.signTransaction, sendRaw: o.sendRaw });
    notifyDone("Transfer complete", what(usdAmt) + " added to Perps Margin.");
    return true;
  } catch (e) {
    o.say(sayWhy(e, "Transfer was not completed."));
    return false;
  }
}
