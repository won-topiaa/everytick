/**
 * Moving USDC or SOL between Spot Wallet and Perps Margin: deposit (activating the margin account automatically on
 * first deposit) and withdraw. Every transaction is signed directly by the trader's wallet.
 */
import type { Transaction } from "@solana/web3.js";
import { prepare, signAndSend } from "@/features/perps/orders";
import { usd } from "@/lib/format";
import { cancelled, sayWhy } from "@/lib/saywhy";
import { parseAmount } from "@/lib/amount";
import { playSound } from "@/lib/sound";
import { bytesToBase64Fast } from "@/lib/eventsource-pool";
import { forgetPayer, hasPayerKey, payerKey, signedByPayer } from "@/features/perps/openpayer";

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
  signRaw?: (raw: Uint8Array) => Promise<Uint8Array>;
  sendRaw: (raw: Uint8Array) => Promise<string>;
  say: (title: string, body?: string) => void;
  autoFuelForRent?: (neededSol: number) => Promise<boolean>;
  embedded?: boolean;
  silent?: boolean;
  /** where the opening is, for a screen that shows it (the open-account card) */
  step?: (s: OpenStep) => void;
};
export type OpenStep = "approve" | "arriving" | "opening";

async function runBuiltInRentFuel(authority: string, signRaw: (raw: Uint8Array) => Promise<Uint8Array>, sendRaw: (raw: Uint8Array) => Promise<string>, say: (title: string, body?: string) => void): Promise<boolean> {
  try {
    const stRes = await fetch("/api/swap/txf?wallet=" + encodeURIComponent(authority), { cache: "no-store" });
    if (!stRes.ok) return false;
    const st = (await stRes.json()) as { walletSol?: number; walletUsdc?: number };
    if ((st.walletUsdc ?? 0) < 2.5) return false;
    const usdcAmount = Math.min(8, Math.max(2.5, Math.ceil(Math.max(0.01, 0.032 - (st.walletSol ?? 0)) * 115 * 10) / 10));
    if ((st.walletUsdc ?? 0) < usdcAmount) return false;
    say("Auto-fueling SOL for Margin activation", `Converting $${usdcAmount.toFixed(2)} USDC → SOL (0% fee, refundable rent)…`);
    const r = await fetch("/api/swap/txf", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: authority, usdcAmount }),
    });
    const j = (await r.json().catch(() => null)) as { ok?: boolean; tx?: string; sponsored?: boolean } | null;
    if (!r.ok || !j?.ok || !j.tx) return false;
    const { VersionedTransaction } = await import("@solana/web3.js");
    const raw = Uint8Array.from(atob(j.tx), (c) => c.charCodeAt(0));
    const decoded = VersionedTransaction.deserialize(raw);
    const signedWire = await signRaw(raw);
    const signedTx = VersionedTransaction.deserialize(signedWire);
    if (j.sponsored && signedTx.signatures[0] && signedTx.signatures[0].every((b) => b === 0)) {
      signedTx.signatures[0] = decoded.signatures[0];
    }
    await sendRaw(signedTx.serialize());
    await new Promise((ok) => setTimeout(ok, 1800));
    return true;
  } catch {
    return false;
  }
}

export const venueSaid = (reason: unknown) => (typeof reason === "string" && reason.trim() ? "Phoenix said: " + reason.trim().slice(0, 220) : undefined);

const inflightRegistrations = new Map<string, Promise<boolean>>();
/**
 * Why the last activation did not go through, for a caller that ran it silently (the ticket, when another venue
 * could take the order) and then has to say something: the plain sentence and, when Phoenix refused, its words.
 */
let lastActivationWhy: string | undefined;
export const activationWhy = () => lastActivationWhy;

export async function ensurePhoenixAccount(o: Registration): Promise<boolean> {
  const { authority } = o;
  const existingJob = inflightRegistrations.get(authority);
  if (existingJob) return existingJob;

  const job = (async (): Promise<boolean> => {
    lastActivationWhy = undefined;
    if (await accountExists(authority)) {
      if (hasPayerKey(authority)) void refundPayer(authority, o.sendRaw).catch(() => undefined);
      return true;
    }
    // a wallet of its own (Phantom, Solflare, Backpack): the wallet sends the rent to a one-off key that opens the
    // account, since a wallet guard's instructions in the registration make Phoenix refuse it (owner, 30 Nov 2026)
    if (!o.embedded) return openWithPayer(o);
    const quiet = Boolean(o.silent || o.embedded);
    if (!quiet) {
      o.say("Activating Margin account", "One-time setup.");
    }
    let reg = await prepare({ kind: "register", authority });
    if (reg.already) {
      if (typeof window !== "undefined") window.dispatchEvent(new Event("et-account"));
      return true;
    }
    if ((!reg.ok || !reg.tx) && reg.code === "low-sol-register") {
      if (o.silent) return false;
      const fueled = o.autoFuelForRent
        ? await o.autoFuelForRent(0.032)
        : o.signRaw
          ? await runBuiltInRentFuel(authority, o.signRaw, o.sendRaw, o.say)
          : false;
      if (fueled) {
        reg = await prepare({ kind: "register", authority });
        if (reg.already) {
          if (typeof window !== "undefined") window.dispatchEvent(new Event("et-account"));
          return true;
        }
      }
    }
    if (!reg.ok || !reg.tx) {
      lastActivationWhy = [sayWhy(reg.message, ""), venueSaid(reg.reason)].filter(Boolean).join(" ") || undefined;
      if (!o.silent) o.say(sayWhy(reg.message, "Could not activate Margin account."), venueSaid(reg.reason));
      return false;
    }
    try {
      let relayConfirmed = false;
      const signature = await signAndSend({
        tx: reg.tx,
        signTransaction: o.signTransaction,
        sendRaw: o.sendRaw,
        skipCosignLock: Boolean(o.embedded),
        cosign: async (signed) => {
          const res = await prepare({ kind: "submit-account", authority, tx: signed });
          if (res.ok && (res.confirmed || res.already)) relayConfirmed = true;
          return res;
        },
      });
      if (relayConfirmed) {
        if (typeof window !== "undefined") window.dispatchEvent(new Event("et-account"));
        return true;
      }
      let registered = false;
      for (const delay of [200, 350, 600, 1000, 1500, 2200, 3000, 4000]) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (await accountExists(authority).catch(() => false)) { registered = true; break; }
      }
      if (!registered) {
        if (!o.silent) {
          o.say("Margin activation pending", "Try again in a moment." + (signature !== "sent" ? " Tx: " + signature : ""));
        }
        return false;
      }
      if (typeof window !== "undefined") window.dispatchEvent(new Event("et-account"));
      return true;
    } catch (e) {
      if (cancelled(e)) {
        if (!o.silent) o.say("Cancelled in your wallet.");
        return false;
      }
      if (await accountExists(authority).catch(() => false)) {
        if (typeof window !== "undefined") window.dispatchEvent(new Event("et-account"));
        return true;
      }
      lastActivationWhy = [sayWhy(e, ""), venueSaid((e as { reason?: unknown })?.reason)].filter(Boolean).join(" ") || undefined;
      if (!o.silent) o.say(sayWhy(e, "Could not activate Margin account."), venueSaid((e as { reason?: unknown })?.reason));
      return false;
    }
  })().finally(() => {
    inflightRegistrations.delete(authority);
  });

  inflightRegistrations.set(authority, job);
  return job;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const solText = (lamports: number) => String(Number((lamports / 1e9).toFixed(4)));
const opened = () => { if (typeof window !== "undefined") window.dispatchEvent(new Event("et-account")); };

/**
 * What is left on the one-off key goes back to the wallet: nothing is asked of the wallet, the key pays its 5,000
 * lamports itself. The key is forgotten once the relay finds it empty, not before (a send that does not land keeps it).
 */
async function refundPayer(authority: string, sendRaw: (raw: Uint8Array) => Promise<string>): Promise<number> {
  const payer = await payerKey(authority);
  const r = await prepare({ kind: "payer-refund", authority, payer: payer.publicKey.toBase58() });
  if (r.ok && r.empty) { forgetPayer(authority); return 0; }
  if (!r.ok || !r.refundTx) throw new Error(r.message || "Could not send it back. Try again in a moment.");
  await sendRaw(await signedByPayer(r.refundTx, payer));
  return r.lamports ?? 0;
}

/** SOL waiting on the one-off key from an opening that did not finish, in lamports (0: none, or no key here). */
export async function openingSolLeft(authority: string): Promise<number> {
  if (!hasPayerKey(authority)) return 0;
  const payer = await payerKey(authority);
  const r = await prepare({ kind: "payer-refund", authority, payer: payer.publicKey.toBase58() });
  if (r.ok && r.empty) { forgetPayer(authority); return 0; }
  return r.ok ? r.lamports ?? 0 : 0;
}

/** Sends that SOL back to the wallet; how much went, in lamports. */
export const returnOpeningSol = refundPayer;

/**
 * The Margin account opened with the trader's SOL through the one-off key (features/perps/openpayer.ts): the relay
 * says what the key needs ("fund-payer": the wallet approves one plain transfer), then hands over the registration,
 * which the key signs here and Phoenix co-signs. The key ends at zero and is forgotten.
 */
async function openWithPayer(o: Registration): Promise<boolean> {
  const { authority } = o;
  const fail = (title: string, why?: string) => {
    lastActivationWhy = [title, why].filter(Boolean).join(" ") || undefined;
    if (!o.silent) o.say(title, why);
    return false;
  };
  let payer;
  try { payer = await payerKey(authority); } catch (e) { return fail(sayWhy(e, "Could not open your trading account.")); }
  const pub = payer.publicKey.toBase58();
  let sentAt = 0, fueled = false, trims = 0;
  try {
    for (const started = Date.now(); Date.now() - started < 120_000;) {
      const reg = await prepare({ kind: "register", authority, payer: pub });
      if (reg.already) {
        void refundPayer(authority, o.sendRaw).catch(() => undefined);
        opened();
        return true;
      }
      if (!reg.ok) {
        if (reg.code === "low-sol-register" && !fueled && !o.silent && (o.autoFuelForRent || o.signRaw)) {
          fueled = true;
          const fuelled = o.autoFuelForRent ? await o.autoFuelForRent(0.032) : await runBuiltInRentFuel(authority, o.signRaw!, o.sendRaw, o.say);
          if (fuelled) continue;
        }
        return fail(sayWhy(reg.message, "Could not open your trading account."), venueSaid(reg.reason));
      }
      if (reg.code === "fund-payer" && reg.fundTx) {
        if (sentAt) {
          // the transfer is on its way: wait for it rather than ask for another
          if (Date.now() - sentAt > 60_000) return fail("Your transfer has not arrived yet.", "Press again in a moment. Nothing is sent twice.");
          await sleep(1200);
          continue;
        }
        o.step?.("approve");
        if (!o.silent) o.say("Approve in your wallet", solText(reg.lamports ?? 0) + " SOL opens your trading account. One approval.");
        await signAndSend({ tx: reg.fundTx, signTransaction: o.signTransaction, sendRaw: o.sendRaw });
        sentAt = Date.now();
        o.step?.("arriving");
        await sleep(900);
        continue;
      }
      if (reg.code === "trim-payer" && reg.trimTx) {
        if (++trims > 2) return fail("Could not open your trading account.", "Try again in a moment.");
        await o.sendRaw(await signedByPayer(reg.trimTx, payer));
        await sleep(1500);
        continue;
      }
      if (reg.tx && reg.payer === pub) {
        o.step?.("opening");
        const wire = bytesToBase64Fast(await signedByPayer(reg.tx, payer));
        const res = await prepare({ kind: "submit-account", authority, payer: pub, tx: wire });
        if (!res.ok) return fail(sayWhy(res.message, "Could not open your trading account."), venueSaid(res.reason));
        let there = Boolean(res.confirmed || res.already);
        for (const delay of [300, 600, 1000, 1500, 2200, 3000]) {
          if (there) break;
          await sleep(delay);
          there = await accountExists(authority).catch(() => false);
        }
        if (!there) return fail("Your trading account is opening.", "Try again in a few seconds.");
        forgetPayer(authority);
        opened();
        return true;
      }
      return fail("Could not open your trading account.", "Try again in a moment.");
    }
    return fail("Opening is taking longer than usual.", "Press again in a moment. Nothing is sent twice.");
  } catch (e) {
    if (cancelled(e)) return fail("Cancelled in your wallet.");
    if (await accountExists(authority).catch(() => false)) { opened(); return true; }
    return fail(sayWhy(e, "Could not open your trading account."), venueSaid((e as { reason?: unknown })?.reason));
  }
}

export async function moveCollateral(o: {
  flow: "deposit" | "withdraw";
  amount: string;
  asset?: "USDC" | "SOL";
  solPosted?: number | null;
  authority: string;
  balance: number | null;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
  signRaw?: (raw: Uint8Array) => Promise<Uint8Array>;
  sendRaw: (raw: Uint8Array) => Promise<string>;
  say: (title: string, body?: string) => void;
  silentToast?: boolean;
  embedded?: boolean;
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
      if (!o.embedded) o.say("Approve in your wallet", "Moving " + what(usdAmt) + " to Spot Wallet.");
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
      if (!o.embedded) o.say("Approve in your wallet", "Moving " + usd(usdAmt) + " to Spot Wallet.");
      await signAndSend({ tx: wd.tx, signTransaction: o.signTransaction, sendRaw: o.sendRaw });
      notifyDone("Transfer complete", usd(usdAmt) + " moved to Spot Wallet.");
      return true;
    }
    if (!(await ensurePhoenixAccount(o))) return false;
    const dep = await prepare({ kind: sol ? "deposit-sol" : "deposit", authority, amount: usdAmt });
    if (!dep.ok || !dep.tx) { o.say(sayWhy(dep.message, "Could not prepare transfer.")); return false; }
    // a sponsored Margin account is paid back once, inside this deposit; the deposit may be trimmed so both fit
    const moved = !sol && dep.depositUsdc != null ? dep.depositUsdc : usdAmt;
    const repayNote = dep.rentRepayUsdc ? " Includes " + usd(dep.rentRepayUsdc) + " one-time Margin account deposit." : "";
    if (!o.embedded) o.say("Approve in your wallet", "Moving " + what(moved) + " to Perps Margin." + repayNote);
    await signAndSend({ tx: dep.tx, signTransaction: o.signTransaction, sendRaw: o.sendRaw });
    notifyDone("Transfer complete", what(moved) + " added to Perps Margin." + repayNote);
    return true;
  } catch (e) {
    o.say(sayWhy(e, "Transfer was not completed."));
    return false;
  }
}
