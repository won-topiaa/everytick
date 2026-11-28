/**
 * What a trader reads when something did not work (tested). Wallets, RPC nodes, Jupiter and the chain throw
 * text written for developers ("WalletSignTransactionError: User rejected the request.", "failed to send
 * transaction: Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1771",
 * "Failed to fetch"). Shown as they are, they tell a trader nothing and look broken. Every failure shown on
 * screen goes through here:
 *   1. a cause we recognise becomes one plain sentence that says what to do;
 *   2. a sentence our own server already wrote for people passes through unchanged;
 *   3. anything else becomes the caller's fallback for that action, and the raw text goes to the console, where a
 *      developer looks.
 */
const KNOWN: [RegExp, string][] = [
  // the wallet's own words for "the person said no"; not any sentence with "cancel" in it ("Could not cancel the order.")
  [/\b(user|transaction|request|signature|signing)\s+(was\s+)?(rejected|cancell?ed|denied|declined)|rejected the request|\buser (rejected|denied|cancell?ed)|cancell?ed in (the |your )?wallet|closed the (popup|window)|^(rejected|denied|declined|cancell?ed)\.?$/i, "Cancelled in your wallet."],
  [/wallet not connected|no wallet|connect a wallet|WalletNotConnected|WalletNotReady/i, "Connect a wallet first."],
  [/insufficient (funds|lamports)|no record of a prior credit|insufficient balance for rent|InsufficientFundsForRent/i, "Your wallet needs a little more SOL for the network fee."],
  [/0x1771|0x1789|slippage|SlippageToleranceExceeded|ExceededSlippage|price moved/i, "The price moved past your slippage limit. Try again."],
  [/block ?height exceeded|blockhash not found|BlockhashNotFound|TransactionExpired|has expired/i, "The transaction expired before it landed. Try again."],
  [/\b429\b|too many requests|rate.?limit/i, "The service is busy. Check the transaction status before trying again."],
  [/failed to fetch|networkerror|network request failed|load failed|ECONNRESET|ETIMEDOUT|AbortError|timed? ?out|signal is aborted/i, "No answer from the network. Check your connection and try again."],
  [/insufficient.*(token|account balance)|0x1\b(?!\d)|custom program error: 0x1$/i, "Not enough of that token in your wallet."],
  [/unexpected_register_transaction_instruction/i, "Your wallet modified the registration transaction. Try again without wallet guard extensions."],
  [/Trader is not frozen; delegated capability update denied/i, "Your Margin account is already open."],
  [/phoenix_busy|Phoenix is busy opening accounts/i, "Margin account activation is busy right now. Try again in a few seconds."],
];

/** the marks of developer text: codes, class names, stack frames, JSON, placeholders */
const TECHNICAL = /0x[0-9a-f]{2,}|\b[A-Z][a-zA-Z]+(Error|Exception)\b|Error:|\bat \S+ \(|[{}[\]]|\b(undefined|null|NaN)\b|\binstruction\b|\bprogram\b|\bsimulat|\brpc\b|\bRPC\b|status \d{3}|\bHTTP\b|https?:\/\/|\b[a-z]+_[a-z_]+\b|\b[a-z]+[A-Z][a-zA-Z]+\(/;

/** a sentence a person wrote: starts with a capital, ends with a stop, nothing technical in it */
export const plain = (t: string) => t.length > 0 && t.length <= 220 && /^[A-Z"“]/.test(t) && /[.!?)"”]$/.test(t) && !TECHNICAL.test(t);

export function sayWhy(e: unknown, fallback: string): string {
  const raw = typeof e === "string" ? e : e instanceof Error ? e.message || e.name : (e as { message?: string })?.message ?? String(e ?? "");
  const text = String(raw || "").trim();
  for (const [re, said] of KNOWN) if (re.test(text)) return said;
  if (plain(text)) return text;
  if (text && typeof console !== "undefined") console.warn("[everytick] shown as \"" + fallback + "\":", text);
  return fallback;
}

/** true when the trader cancelled in the wallet: shown softly, not as an error */
export const cancelled = (e: unknown) => sayWhy(e, "") === "Cancelled in your wallet.";
