# Everytick

Everytick is a Solana trading terminal for researching a token and reviewing a
swap without copying its mint address between apps.

## Why Everytick

- Compare a token's chart with recent swaps, then review the quote in the ticket beside it.
- Follow launches from creation to graduation with holder concentration and mint permissions on the cards.
- Browse tokenized stocks and Pre-IPO tokens, then open either in the same terminal.
- Open **Bubble Map** from the chart to see which large holders are linked and how much they hold together.

**[Open the terminal — no wallet needed to browse](https://everytick.xyz/os)** ·
[Pitch deck (PDF)](https://github.com/won-topiaa/everytick/releases/download/v0.1.0-hackathon/everytick-pitch-en.pdf) ·
[Product docs](https://everytick.xyz/docs)

![NVDAx candlestick chart above recent swaps, with the swap ticket on the right and no wallet connected](docs/images/nvdax-terminal.png)

*NVDAx: candles and recent swaps on the left; route, fee and price impact on the right.*

## Inside the terminal

Screenshots from December 9, 2026, with no wallet connected. Figures are snapshots, not live quotes.

| Trenches · Screen a launch | Stocks & Pre-IPO · Compare markets |
| --- | --- |
| ![Trenches with three launch stages, per-column search fields and holder and mint badges](docs/images/trenches-filtered-live.png) | ![Pre-IPO token cards above sector filters and a stock table with volume and liquidity columns](docs/images/stocks-preipo-live.png) |
| Each launch stage has its own search (screenshot filtered by name). Cards show the top ten holders' share, developer holdings and mint permissions where available. | Pre-IPO cards appear above tokenized stocks. Filter stocks by sector and compare trading volume with available liquidity. |

### Bubble Map · Inspect concentration

![NVDAx Bubble Map with a selected 5.1% holder and two other wallets highlighted](docs/images/bubble-map-selected-live.png)

The selected NVDAx holder had 5.1% of supply. With two other wallets linked by a common funder, the group held 6.3%. A link is a clue, not proof of common ownership.

For ongoing research, use **Explore** to filter tokens, **Wallet Tracker** to
follow activity at selected addresses, or **X Callouts** to see links from token
profiles alongside market headlines.

## Try it without placing a trade

1. Open [Stocks & Pre-IPO](https://everytick.xyz/os?tab=stocks) and find **NVDAx** in the stock table.
2. Select the stock name, not **Buy**, to open its chart. Compare the recent trades below the candles with the swap ticket on the right.
3. Open **Bubble Map** and select a holder to inspect its share and any linked wallets. No wallet connection or signature is needed.

## Know what you're looking at

**Markets and research.** Tokenized stocks carry issuer-specific rights, not
direct brokerage ownership. A Pre-IPO token does not guarantee private shares
or an IPO allocation. Chart Ask requires a signed-in wallet, a supported stock
or Pre-IPO token and an enabled service. Check its sources: a headline does not
establish what caused a price move. [Markets and research](docs/features/MARKETS.md).

**Orders and funding.** Everytick builds a standard swap; your wallet signs it.
Take-profit and stop-loss rules need an open terminal tab, current prices,
a usable quote and a signing wallet; they do not guarantee an exit.
**Add funds → Card / Bank** offers
provider funding and a MoonPay link for Solana USDC. Availability, verification,
fees and limits depend on your region and the provider. [Wallet and trading details](docs/features/TRADING.md).

## Source scope

This public repository contains the server side of Everytick: API routes, market,
Ask, Intent and wallet-data logic, the trading relay, deployment and operations
scripts, and their tests. The browser interface and chart engine are not published
here, so the terminal itself cannot be built from this repository. Use the
[live terminal](https://everytick.xyz/os) to try the product; see the
[development guide](docs/DEVELOPMENT.md) for running the server-side checks.

## Repository guide

- [Architecture](docs/ARCHITECTURE.md) and [development](docs/DEVELOPMENT.md) — request flow, setup and tests.
- [Intent Engine](https://everytick.xyz/intent) — translates a trading instruction into a plan for review. A preview is not an order; execution requires a matching, current live plan.
- [HTTP routes](docs/API.md) — contracts for external callers, including legacy market data. For programmatic swaps, see the [versioned trading API](https://everytick.xyz/docs/trading-api).
- [Deployment and operations](docs/OPERATIONS.md) — health checks, live releases and rollback.
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md) — propose a change or report a vulnerability privately.

The [Superteam Korea hackathon submission](https://github.com/won-topiaa/everytick/releases/tag/v0.1.0-hackathon)
is the **Solana Venture track** snapshot. It includes the submitted deck; `main`
continues beyond that tag.
