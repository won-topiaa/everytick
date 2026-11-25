import "server-only";
/**
 * The everytick Telegram bot (spec: claude/bot-api-and-telegram-spec-2026-11-16.md).
 *
 * It is a client of everytick like any other: prices and tokens from the same endpoints the terminal reads, a
 * trader's perps through the Trading API with a key for their own linked wallet. It never holds a wallet key: a
 * trade is a plan stored here and a button that opens everytick, where the trader's wallet signs it.
 *
 * Long polling (getUpdates), on the primary's worker only: Telegram allows one reader per token, the CDN has no
 * spare write route for a webhook, and nothing has to reach us from outside. On when TG_BOT_TOKEN is set.
 */
import { readCommand, HELP, priceText, usdText, type Plan } from "../model/commands";
import { dueRules, ruleProblem, ruleWords, type Rule } from "../model/rules";
import { addRule, allRules, checking, finishReceipt, deleteRule, kvGet, kvSet, linkToken, newIntent, rulesOf, said, unlink, unsaid, walletOf } from "./db";
import { rpc } from "@/lib/server/rpc";
import { confirmation } from "../model/receipt";
import { makeKey } from "../../botapi/model/key";
import { apiSecret } from "../../../lib/server/apisecret";
import { ROLE, WEB_URL } from "../../../lib/server/role";

const TOKEN = () => (process.env.TG_BOT_TOKEN || "").trim();
const TG = () => (process.env.TG_API_BASE || "https://api.telegram.org").replace(/\/$/, "");
const SITE = () => (process.env.PUBLIC_URL || "https://everytick.xyz").replace(/\/$/, "");
const SELF = () => "http://127.0.0.1:" + (process.env.PORT || 3000);
const WEB = () => (ROLE === "worker" ? WEB_URL : SELF());
const short = (k: string) => k.slice(0, 4) + "…" + k.slice(-4);

type Button = { text: string; url: string };
export async function tg<T = unknown>(method: string, body: Record<string, unknown>, timeoutMs = 10_000): Promise<T | null> {
  if (!TOKEN()) return null;
  const r = await fetch(TG() + "/bot" + TOKEN() + "/" + method, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
  const j = (await r?.json().catch(() => null)) as { ok?: boolean; result?: T } | null;
  return j?.ok ? (j.result as T) : null;
}
export function say(chat: number, text: string, buttons: Button[] = []) {
  return tg("sendMessage", { chat_id: chat, text, disable_web_page_preview: true, ...(buttons.length ? { reply_markup: { inline_keyboard: buttons.map((b) => [b]) } } : {}) });
}

type Market = { symbol: string; mark: number | null; mid: number | null; change: number | null; baseLotsDecimals: number };
let marketsKept: { at: number; list: Market[] } = { at: 0, list: [] };
async function markets(): Promise<Market[]> {
  if (Date.now() - marketsKept.at < 3000 && marketsKept.list.length) return marketsKept.list;
  const r = await fetch(WEB() + "/api/live/markets", { cache: "no-store", signal: AbortSignal.timeout(4000) }).catch(() => null);
  const list = r?.ok ? (((await r.json()) as { markets?: Market[] }).markets || []) : [];
  if (list.length) marketsKept = { at: Date.now(), list };
  return marketsKept.list;
}
const markOf = (m: Market | undefined) => (m ? m.mark ?? m.mid ?? null : null);

type Token = { mint: string; symbol: string; price?: number | null; change24h?: number | null; liquidity?: number | null; verified?: boolean };
/** A mint as given, or the symbol's most liquid token, verified ones first (many tokens share a symbol). */
async function findToken(q: string): Promise<Token | null> {
  const r = await fetch(SELF() + "/api/tokens/search?q=" + encodeURIComponent(q), { cache: "no-store", signal: AbortSignal.timeout(5000) }).catch(() => null);
  const list = r?.ok ? (((await r.json()) as { items?: Token[] }).items || []) : [];
  const exact = list.find((t) => t.mint === q);
  if (exact) return exact;
  // "$WIF" is how the real WIF is listed: the sign is not part of the name
  const norm = (x: string) => x.replace(/^\$/, "").toUpperCase();
  const same = list.filter((t) => norm(t.symbol || "") === norm(q));
  same.sort((a, b) => Number(!!b.verified) - Number(!!a.verified) || (b.liquidity || 0) - (a.liquidity || 0));
  return same[0] || null;
}

/** The trader's perps, through the Trading API with a key for their own wallet (the key cannot move funds). */
async function positions(wallet: string) {
  const secret = apiSecret();
  if (!secret) return null;
  const key = makeKey(wallet, Math.floor(Date.now() / 1000), secret);
  const r = await fetch(SELF() + "/api/tx/v1/perps/positions", { headers: { authorization: "Bearer " + key }, cache: "no-store", signal: AbortSignal.timeout(15_000) }).catch(() => null);
  return r?.ok ? ((await r.json()) as { positions: { venue: string; symbol: string; side: string; size?: number; sizeUsd?: number; entry: number | null; mark: number | null; pnlUsd: number | null }[]; unread: string[] }) : null;
}

function signButton(id: string, label = "Sign in your wallet"): Button { return { text: label, url: SITE() + "/tg/o/" + id }; }
const NEEDS_WALLET = "Link your wallet first: /start";

/** One message in, the answer out. */
export async function answer(chat: number, username: string | null, text: string): Promise<void> {
  const plan: Plan = readCommand(text);
  const wallet = walletOf(chat);
  switch (plan.kind) {
    case "start": {
      if (wallet && plan.payload !== "relink") { await say(chat, "Linked to " + short(wallet) + ".\n\n" + HELP); return; }
      const t = linkToken(chat, username);
      await say(chat, "Link the wallet you trade with. It signs one message to prove it is yours; nothing is sent from it.", [{ text: "Link my wallet", url: SITE() + "/tg/link?t=" + t }]);
      return;
    }
    case "help": await say(chat, HELP); return;
    case "unknown": await say(chat, "That is not a command here.\n\n" + HELP); return;
    case "problem": await say(chat, plan.text); return;
    case "wallet": await say(chat, wallet ? "Linked to " + wallet + ".\n/disconnect unlinks it." : NEEDS_WALLET); return;
    case "disconnect": unlink(chat); await say(chat, "Unlinked. Your rules stay; /start links a wallet again."); return;
    case "price": {
      const m = (await markets()).find((x) => x.symbol === plan.symbol);
      if (m && markOf(m) != null) { await say(chat, plan.symbol + " perp " + priceText(markOf(m)!) + (m.change != null ? " (" + (m.change >= 0 ? "+" : "−") + Math.abs(m.change).toFixed(2) + "% today)" : "")); return; }
      const t = await findToken(plan.symbol);
      await say(chat, t && t.price ? t.symbol + " " + priceText(t.price) + (t.change24h != null ? " (" + (t.change24h >= 0 ? "+" : "−") + Math.abs(t.change24h).toFixed(2) + "% today)" : "") + "\n" + t.mint : "No price for " + plan.symbol + ".");
      return;
    }
    case "positions": {
      if (!wallet) { await say(chat, NEEDS_WALLET); return; }
      const p = await positions(wallet);
      if (!p) { await say(chat, "Your positions could not be read just now. Try again in a moment."); return; }
      if (!p.positions.length) { await say(chat, "No open perps on " + short(wallet) + "."); return; }
      const lines = p.positions.slice(0, 20).map((x) => x.symbol + " " + x.side + " " + (x.size != null ? Math.abs(x.size) : usdText(x.sizeUsd || 0)) + " on " + x.venue + (x.entry ? " from " + priceText(x.entry) : "") + (x.pnlUsd != null ? ", " + usdText(x.pnlUsd) : ""));
      await say(chat, lines.join("\n") + (p.unread.length ? "\n\nNot read this time: " + p.unread.join(", ") : ""));
      return;
    }
    case "buy": case "sell": {
      if (!wallet) { await say(chat, NEEDS_WALLET); return; }
      const t = await findToken(plan.token);
      if (!t) { await say(chat, "No token called " + plan.token + ". Send its mint address instead."); return; }
      const i = newIntent(chat, wallet, plan.kind === "buy" ? { kind: "buy", mint: t.mint, symbol: t.symbol, sol: plan.sol } : { kind: "sell", mint: t.mint, symbol: t.symbol, percent: plan.percent });
      // many tokens share a name: say which one this is, and warn when it is not verified
      const which = (t.verified ? "Verified" : "Not verified: check the address before you sign") + (t.liquidity ? ", " + usdText(t.liquidity).replace(/\.\d\d$/, "") + " liquidity" : "");
      await say(chat, (plan.kind === "buy" ? "Buy " + t.symbol + " with " + plan.sol + " SOL" : "Sell " + plan.percent + "% of your " + t.symbol) + "\n" + t.mint + "\n" + which + "\n\nOpen it and your wallet signs. Ready for 10 minutes.", [signButton(i.id)]);
      return;
    }
    case "perp": case "close": {
      if (!wallet) { await say(chat, NEEDS_WALLET); return; }
      const m = (await markets()).find((x) => x.symbol === plan.symbol);
      if (!m) { await say(chat, "There is no " + plan.symbol + " market on Phoenix."); return; }
      const i = newIntent(chat, wallet, plan.kind === "perp" ? { kind: "perp", side: plan.side, symbol: plan.symbol, usd: plan.usd } : { kind: "close", symbol: plan.symbol });
      await say(chat, (plan.kind === "perp" ? "A " + usdText(plan.usd) + " " + plan.side + " on " + plan.symbol + " (Phoenix, cross margin), now " + priceText(markOf(m) ?? 0) : "Close your " + plan.symbol + " position on Phoenix") + "\n\nOpen it and your wallet signs. Ready for 10 minutes.", [signButton(i.id)]);
      return;
    }
    case "alert": case "when": {
      const list = await markets();
      const m = list.find((x) => x.symbol === plan.symbol);
      const why = ruleProblem(rulesOf(chat), plan.symbol, plan.dir, plan.price, markOf(m), !!m);
      if (why) { await say(chat, why); return; }
      if (plan.kind === "when" && !wallet) { await say(chat, NEEDS_WALLET); return; }
      const r = addRule({ chat, symbol: plan.symbol, dir: plan.dir, price: plan.price, action: plan.kind === "alert" ? { kind: "alert" } : { kind: "order", side: plan.side, usd: plan.usd } });
      await say(chat, "Set: " + ruleWords(r) + ".\n/rules lists yours.");
      return;
    }
    case "rules": {
      const rs = rulesOf(chat);
      await say(chat, rs.length ? rs.map((r, i) => i + 1 + ". " + ruleWords(r)).join("\n") + "\n\n/delete and its number removes one." : "No rules yet.\n/alert SOL > 80 or /when SOL < 65 long 100");
      return;
    }
    case "delete": {
      const rs = rulesOf(chat), r = rs[plan.n - 1];
      if (!r) { await say(chat, "There is no rule " + plan.n + ". /rules lists them."); return; }
      deleteRule(r.id);
      await say(chat, "Removed: " + ruleWords(r) + ".");
      return;
    }
  }
}

/** Rules against the marks: an alert is said, an order is prepared for the wallet to sign. Each fires once. */
async function watchRules() {
  const rs: Rule[] = allRules();
  if (!rs.length) return;
  const list = await markets();
  if (!list.length) return;
  const { hit } = dueRules(rs, (s) => markOf(list.find((m) => m.symbol === s)));
  for (const h of hit) {
    deleteRule(h.rule.id);
    const r = h.rule;
    if (r.action.kind === "alert") { await say(r.chat, r.symbol + " is " + r.dir + " " + priceText(r.price) + ": now " + priceText(h.price) + "."); continue; }
    const wallet = walletOf(r.chat);
    if (!wallet) { await say(r.chat, r.symbol + " crossed " + priceText(r.price) + ", but no wallet is linked for the order. /start"); continue; }
    const i = newIntent(r.chat, wallet, { kind: "perp", side: r.action.side, symbol: r.symbol, usd: r.action.usd });
    await say(r.chat, r.symbol + " is " + r.dir + " " + priceText(r.price) + " (now " + priceText(h.price) + "). Your " + usdText(r.action.usd) + " " + r.action.side + " is ready.", [signButton(i.id)]);
  }
}

let lastCheckedId = "";
async function checkReceipts() {
  const rows = checking(lastCheckedId);
  if (!rows.length) { lastCheckedId = ""; return; }
  const statuses = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>(
    "getSignatureStatuses", [rows.map(row => row.signature), { searchTransactionHistory: true }], 5000,
  );
  if (!Array.isArray(statuses?.value) || statuses.value.length !== rows.length) return;
  for (const [i, row] of rows.entries()) {
    const status = confirmation(statuses.value[i]);
    if (status) finishReceipt(row.id, status);
    else if (!statuses.value[i] && Date.now() > row.expires + 20 * 60_000) finishReceipt(row.id, "unconfirmed");
  }
  lastCheckedId = rows.length === 64 ? rows[rows.length - 1].id : "";
}

async function tellResults() {
  for (const i of unsaid()) {
    const sig = i.signature && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(i.signature) ? i.signature : null;
    const link = sig ? " https://solscan.io/tx/" + sig : "";
    const message = !i.receipt_digest ? "Historical order report. The original transaction match is unavailable."
      : i.status === "sent" ? "Transaction confirmed." : i.status === "unconfirmed"
      ? "Confirmation is still unavailable. Check the transaction before placing another order."
      : sig ? "The transaction failed on chain." : "The order was not sent.";
    if (await say(i.chat, message + link)) said(i.id);
  }
}

let started = false;
export function startBot() {
  if (started || !TOKEN()) return;
  started = true;
  // the menu Telegram shows beside the message box
  void tg("setMyCommands", { commands: [
    ["price", "The price now: /price SOL"], ["buy", "Buy a token with SOL: /buy WIF 0.5"], ["sell", "Sell a part: /sell WIF 50%"],
    ["long", "A perp long in dollars: /long SOL 100"], ["short", "A perp short: /short SOL 100"], ["close", "Close a perp: /close SOL"],
    ["positions", "Your perps"], ["alert", "A message at a price: /alert SOL > 80"], ["when", "An order ready at a price: /when SOL < 65 long 100"],
    ["rules", "Your alerts and rules"], ["wallet", "The linked wallet"], ["help", "What the bot does"],
  ].map(([command, description]) => ({ command, description })) });
  let offset = Number(kvGet("offset") || 0);
  const poll = async () => {
    const updates = await tg<{ update_id: number; message?: { chat: { id: number }; from?: { username?: string }; text?: string } }[]>("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, 35_000).catch(() => null);
    for (const u of updates || []) {
      offset = u.update_id + 1;
      kvSet("offset", String(offset));
      const m = u.message;
      if (!m?.text || typeof m.chat?.id !== "number") continue;
      try { await answer(m.chat.id, m.from?.username || null, m.text); } catch (e) { console.warn("[telegram] " + String((e as Error)?.message || e).slice(0, 200)); await say(m.chat.id, "Something went wrong with that. Try again in a moment."); }
    }
    setTimeout(poll, updates ? 0 : 5000);
  };
  void poll();
  const tick = async () => { try { await Promise.allSettled([watchRules(), checkReceipts()]); await tellResults(); } catch (e) { console.warn("[telegram] " + String((e as Error)?.message || e).slice(0, 200)); } setTimeout(tick, 4000); };
  setTimeout(tick, 4000);
  console.log("[telegram] bot on");
}
