/**
 * The everytick Telegram bot's commands, as words in and plans out. Pure, so every reading of a message is tested.
 *
 * The bot never holds a key: an order is a plan the bot stores and a button that opens everytick, where the
 * trader's own wallet signs it (the owner's choice, 16 Nov 2026). Rules ("tell me when SOL is above 80", "when SOL
 * is below 65, get a long of $100 ready") live in the one bot; each person keeps their own.
 */
export type Dir = "above" | "below";
export type Plan =
  | { kind: "start"; payload: string | null }
  | { kind: "help" }
  | { kind: "price"; symbol: string }
  | { kind: "positions" }
  | { kind: "wallet" }
  | { kind: "disconnect" }
  | { kind: "buy"; token: string; sol: number }
  | { kind: "sell"; token: string; percent: number }
  | { kind: "perp"; side: "long" | "short"; symbol: string; usd: number }
  | { kind: "close"; symbol: string }
  | { kind: "alert"; symbol: string; dir: Dir; price: number }
  | { kind: "when"; symbol: string; dir: Dir; price: number; side: "long" | "short"; usd: number }
  | { kind: "rules" }
  | { kind: "delete"; n: number }
  | { kind: "unknown"; text: string }
  | { kind: "problem"; text: string };

const SYMBOL = /^[A-Za-z0-9._-]{1,24}$/;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const num = (s: string | undefined) => {
  if (!s) return NaN;
  const t = s.replace(/[$,]/g, "").trim();
  if (/^\d+(\.\d+)?k$/i.test(t)) return Number(t.slice(0, -1)) * 1000;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
};
const dirOf = (s: string | undefined): Dir | null => (s === ">" || s === ">=" || s === "above" ? "above" : s === "<" || s === "<=" || s === "below" ? "below" : null);
/** "SOL>80" and "SOL > 80" read the same */
const spaced = (t: string) => t.replace(/([A-Za-z0-9])\s*(>=|<=|>|<)\s*(\d)/g, "$1 $2 $3");

export const HELP = [
  "everytick in Telegram. Your wallet signs every trade; this bot never holds a key.",
  "",
  "/price SOL: the price now",
  "/buy WIF 0.5: buy a token with 0.5 SOL",
  "/sell WIF 50%: sell half of what you hold",
  "/long SOL 100: a $100 long on Phoenix (/short the same)",
  "/close SOL: close your SOL perp",
  "/positions: your perps",
  "/alert SOL > 80: a message when SOL crosses 80",
  "/when SOL < 65 long 100: when SOL crosses 65, a $100 long is ready to sign",
  "/rules: your alerts and rules; /delete 2 removes the second",
  "/wallet: which wallet is linked; /disconnect to unlink",
].join("\n");

export function readCommand(raw: string): Plan {
  const text = spaced(String(raw || "").trim()).replace(/\s+/g, " ");
  const m = /^\/([a-z_]+)(?:@[A-Za-z0-9_]+)?(?: (.*))?$/i.exec(text);
  if (!m) return { kind: "unknown", text };
  const cmd = m[1].toLowerCase(), args = (m[2] || "").split(" ").filter(Boolean);
  const sym = (s: string | undefined) => (s && SYMBOL.test(s) ? s.toUpperCase() : null);
  switch (cmd) {
    case "start": return { kind: "start", payload: args[0] && /^[A-Za-z0-9_-]{1,64}$/.test(args[0]) ? args[0] : null };
    case "help": return { kind: "help" };
    case "positions": case "pos": return { kind: "positions" };
    case "wallet": return { kind: "wallet" };
    case "disconnect": case "unlink": return { kind: "disconnect" };
    case "rules": case "alerts": return { kind: "rules" };
    case "price": case "p": { const s = sym(args[0]); return s ? { kind: "price", symbol: s } : { kind: "problem", text: "Which market? /price SOL" }; }
    case "buy": {
      const token = args[0], sol = num(args[1]);
      if (!token || !(SYMBOL.test(token) || MINT.test(token))) return { kind: "problem", text: "Which token? /buy WIF 0.5 (or its mint address)" };
      if (!(sol > 0) || sol > 1000) return { kind: "problem", text: "How much SOL? /buy " + token + " 0.5" };
      return { kind: "buy", token: MINT.test(token) ? token : token.toUpperCase(), sol };
    }
    case "sell": {
      const token = args[0], pct = num((args[1] || "").replace(/%$/, ""));
      if (!token || !(SYMBOL.test(token) || MINT.test(token))) return { kind: "problem", text: "Which token? /sell WIF 50%" };
      if (!(pct > 0 && pct <= 100)) return { kind: "problem", text: "How much of it, in percent? /sell " + token + " 50%" };
      return { kind: "sell", token: MINT.test(token) ? token : token.toUpperCase(), percent: pct };
    }
    case "long": case "short": {
      const s = sym(args[0]), usd = num(args[1]);
      if (!s) return { kind: "problem", text: "Which market? /" + cmd + " SOL 100" };
      if (!(usd >= 1) || usd > 1_000_000) return { kind: "problem", text: "How many dollars? /" + cmd + " " + s + " 100" };
      return { kind: "perp", side: cmd, symbol: s, usd };
    }
    case "close": { const s = sym(args[0]); return s ? { kind: "close", symbol: s } : { kind: "problem", text: "Which position? /close SOL" }; }
    case "alert": {
      const s = sym(args[0]), d = dirOf(args[1]), p = num(args[2]);
      if (!s || !d || !(p > 0)) return { kind: "problem", text: "Like this: /alert SOL > 80" };
      return { kind: "alert", symbol: s, dir: d, price: p };
    }
    case "when": {
      const s = sym(args[0]), d = dirOf(args[1]), p = num(args[2]), side = (args[3] || "").toLowerCase(), usd = num(args[4]);
      if (!s || !d || !(p > 0) || (side !== "long" && side !== "short") || !(usd >= 1)) return { kind: "problem", text: "Like this: /when SOL < 65 long 100" };
      return { kind: "when", symbol: s, dir: d, price: p, side, usd };
    }
    case "delete": case "del": { const n = num(args[0]); return Number.isInteger(n) && n >= 1 ? { kind: "delete", n } : { kind: "problem", text: "Which one? /delete 2 (the number from /rules)" }; }
    default: return { kind: "unknown", text };
  }
}

/** A price the way the terminal writes it: more digits for small prices. */
export function priceText(p: number): string {
  if (!Number.isFinite(p)) return "—";
  const dp = p >= 1000 ? 2 : p >= 1 ? 4 : p >= 0.01 ? 6 : 8;
  return "$" + Number(p.toFixed(dp)).toLocaleString("en-US", { maximumFractionDigits: dp });
}
export const usdText = (n: number) => (n < 0 ? "−" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
