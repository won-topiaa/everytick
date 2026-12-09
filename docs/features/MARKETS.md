# Markets and research

[Repository guide](../../README.md#repository-guide) · [Wallet and trading](TRADING.md)

**Start without a wallet.** In `/os`, the [discovery boards](../../features/trench/TrenchBoards.tsx)
separate **Newly created**, **About to graduate** and **Graduated** tokens.
Use **Explore** to compare assets or **Stocks & Pre-IPO** to find company-linked
tokens. A token linked to a company is not necessarily a share: check its issuer,
rights and restrictions rather than relying on a ticker.

Landing-page search opens tokenized shares by their mint. Old Earn and perpetual
market links (such as `/earn` and `/trade?market=NVDA`) explain that the destination
is unavailable; they do not open a similarly named token. `/stocks` still opens
the Stocks & Pre-IPO tab.

## Read a token before trading it

Select an asset to open the [trade view](../../features/trench/TrenchTradeView.tsx).
Read its candles alongside trades, holders and pools. The
[risk panel](../../features/asset/panels/RiskPanel.tsx) helps flag issues worth
investigating. The [Bubble Map](../../features/asset/BubbleMap.tsx) shows holder
relationships such as a shared funding wallet or transfers. A connection is not
proof of common ownership, and an absence of warnings does not establish safety.

## Ask about a stock

On a listed stock or Pre-IPO token, a signed-in wallet can ask about a selected
chart period when Ask is enabled. The [Ask route](../../app/api/points/ask/route.ts)
checks the asset against the server catalog, obtains candles for the period and
streams an answer. Read its linked sources; a headline near a price move does
not establish what caused it. No candles for a requested period, missing provider
configuration and exhausted budgets are distinct reasons an answer may be unavailable.
If the stream fails, Ask keeps any text received, labels it as a partial answer
and leaves it out of the conversation history sent with your next question.

This is not the old Scout chat. The [route configuration](../../next.config.mjs)
archives conversational Scout and personal-agent routes, while leaving
deterministic decision and outlook endpoints separate. Local prerequisites for
Ask are in the [development guide](../DEVELOPMENT.md#limits-of-this-snapshot).
