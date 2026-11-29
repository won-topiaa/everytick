/**
 * The one-off key that opens the Phoenix Margin account with the trader's own SOL (owner, 30 Nov 2026: "users pay it
 * themselves; make it easy for first-time users"). Phantom adds its own guard instructions to whatever the wallet
 * signs and Phoenix refuses a registration that carries them, so the wallet signs only a plain transfer to this key and
 * this key signs the registration (the relay's `registerWithPayer`). It is kept in this browser per wallet until the
 * account is open, so a closed tab does not strand the SOL sent to it; the registration spends it to zero, and
 * anything left goes back to the wallet (`payer-refund`).
 */
import type { Keypair } from "@solana/web3.js";

const PREFIX = "et-open-payer-v1:";

export async function payerKey(authority: string): Promise<Keypair> {
  const { Keypair } = await import("@solana/web3.js");
  try {
    const raw = localStorage.getItem(PREFIX + authority);
    const arr = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(arr) && arr.length === 64 && arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return Keypair.fromSecretKey(Uint8Array.from(arr as number[]));
    }
  } catch { /* unreadable: make a new one */ }
  const kp = Keypair.generate();
  // kept before any SOL is sent to it: a key that cannot be stored is not used
  localStorage.setItem(PREFIX + authority, JSON.stringify(Array.from(kp.secretKey)));
  if (localStorage.getItem(PREFIX + authority) == null) throw new Error("This browser could not keep the opening key. Check its storage settings.");
  return kp;
}

export function hasPayerKey(authority: string): boolean {
  try { return localStorage.getItem(PREFIX + authority) != null; } catch { return false; }
}

export function forgetPayer(authority: string) {
  try { localStorage.removeItem(PREFIX + authority); } catch { /* nothing kept */ }
}

/** base64 of a relay-built transaction, signed by the one-off key */
export async function signedByPayer(b64: string, payer: Keypair): Promise<Uint8Array> {
  const { Transaction } = await import("@solana/web3.js");
  const tx = Transaction.from(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  tx.partialSign(payer);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}
