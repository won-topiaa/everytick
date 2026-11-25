import "server-only";

/** Readable reason for a failed Phoenix / Ember transaction, from its program logs. Mirrors relay/server.mjs. */
export function reasonOf(logs: string[] = [], err?: unknown): string {
  const text = logs.join("\n");
  const ember = /EmberError: (\d+) - ([^\n]+)/.exec(text);
  if (ember) {
    if (/Insufficient balance/i.test(ember[2])) return "Not enough USDC in your wallet for this deposit.";
    return ember[2].replace(/\. Expected.*$/, "") + ".";
  }
  if (/insufficient funds|Attempt to debit an account but found no record of a prior credit/i.test(text)) return "Your wallet needs a little SOL to pay the network fee.";
  const rules: [RegExp, string][] = [
    [/insufficient.*(margin|collateral)|margin.*insufficient|InsufficientMargin|initial margin/i, "Not enough margin for this order. Lower the size or add funds."],
    [/reduce.?only/i, "Reduce-only: this order would open or grow a position."],
    [/post.?only|would cross/i, "Post-only: this price would trade immediately."],
    [/Value out of bounds|exceeds.*(max|limit)|too large/i, "That size is larger than this market allows."],
    [/below.*minimum|min(imum)? (order|size)|too small|size must be non-zero/i, "That size is below this market's minimum."],
    [/does not meet minimum requirements/i, "The order could not fill within its price limit. The book moved or was too thin."],
    [/Position not found/i, "There is no open position in this market."],
    [/market.*(closed|paused|halt|not active)|trading.*(halt|paused)/i, "This market is not trading right now."],
    [/price band|outside.*band|slippage/i, "The price moved past your limit."],
    [/blockhash not found|BlockhashNotFound/i, "The transaction expired before it landed. Try again."],
  ];
  for (const [re, msg] of rules) if (re.test(text)) return msg;
  if (/BlockhashNotFound/.test(JSON.stringify(err ?? ""))) return "The transaction expired before it landed. Try again.";
  const last = logs.filter((l) => /^Program log: /.test(l) && !/Instruction:|invoke|consumed|success/i.test(l)).pop();
  return last ? "The exchange rejected it: " + last.replace(/^Program log: /, "").replace(/^"|"$/g, "").slice(0, 140) : "The transaction failed on chain.";
}
