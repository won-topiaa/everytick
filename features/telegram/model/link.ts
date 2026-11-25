/** What a wallet signs to link a Telegram chat: the wallet, the one-time code from the bot, and that nothing is sent. */
export function linkMessage(wallet: string, code: string): string {
  return ["Link this wallet to the everytick Telegram bot.", "", "Wallet: " + wallet, "Code: " + code, "", "This proves the wallet is yours. It does not send a transaction, and the bot never holds a key."].join("\n");
}
export const LINK_CODE = /^[A-Za-z0-9_-]{16,40}$/;
