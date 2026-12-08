/**
 * Saying chart alert firings on Telegram. One message per wallet per pass, however many rules fired, so a busy
 * market sends a few messages, not a storm. Kept apart from the bot (bot.ts) so it can be tried without one.
 */
export interface Pending { id: number; wallet: string; text: string; attempts: number }
export interface DeliverDeps {
  /** Telegram chats linked to the wallet */
  chatsOf: (wallet: string) => number[];
  /** sends, or null when Telegram did not take it (or the bot has no token) */
  say: (chat: number, text: string, buttons: { text: string; url: string }[]) => Promise<unknown>;
  mark: (ids: number[], delivery: "sent" | "no_telegram" | "failed" | "retry") => void;
  /** false: the bot is not running here (no token), nothing can be sent */
  telegram: boolean;
  site: string;
}
export const MAX_ATTEMPTS = 5;
/** Telegram's own limit is 4096 characters */
const MAX_TEXT = 3500;

export function messageFor(texts: string[]): string {
  const head = texts.length === 1 ? "🔔 Chart alert" : "🔔 " + texts.length + " chart alerts";
  let out = head;
  let shown = 0;
  for (const t of texts) {
    if ((out + "\n\n" + t).length > MAX_TEXT) break;
    out += "\n\n" + t;
    shown++;
  }
  if (shown < texts.length) out += "\n\n…and " + (texts.length - shown) + " more on everytick.";
  return out;
}

/** Sends what is pending; returns how many wallets were told. */
export async function deliver(events: Pending[], deps: DeliverDeps): Promise<number> {
  const byWallet = new Map<string, Pending[]>();
  for (const e of events) byWallet.set(e.wallet, [...(byWallet.get(e.wallet) || []), e]);
  let told = 0;
  for (const [wallet, list] of byWallet) {
    const ids = list.map((e) => e.id);
    const chats = deps.telegram ? deps.chatsOf(wallet) : [];
    if (!chats.length) { deps.mark(ids, "no_telegram"); continue; }
    const text = messageFor(list.map((e) => e.text));
    let sent = false;
    for (const chat of chats) if ((await deps.say(chat, text, [{ text: "Open alerts", url: deps.site }]).catch(() => null)) != null) sent = true;
    if (sent) { deps.mark(ids, "sent"); told++; continue; }
    const giveUp = list.filter((e) => e.attempts + 1 >= MAX_ATTEMPTS).map((e) => e.id);
    const again = ids.filter((id) => !giveUp.includes(id));
    if (giveUp.length) deps.mark(giveUp, "failed");
    if (again.length) deps.mark(again, "retry");
  }
  return told;
}
