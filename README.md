# Everytick

Everytick is a Solana trading terminal for people following new token launches,
tokenized stocks and Pre-IPO markets. Pick a token once: its chart, trades,
holders, liquidity pools and swap ticket stay together. You can investigate a
price move without copying the mint address between a scanner, a chart and a swap app.

**[Open the terminal — no wallet needed to browse](https://everytick.xyz/os)** ·
[Pitch deck (PDF)](https://github.com/won-topiaa/everytick/releases/download/v0.1.0-hackathon/everytick-pitch-en.pdf) ·
[Product docs](https://everytick.xyz/docs)

![NVDAx candlestick chart above recent swaps, with the swap ticket on the right and no wallet connected](docs/images/nvdax-terminal.png)

*NVDAx in the live terminal. Compare a candle with the swaps beneath it, then read the route, fee and price impact in the ticket on the right, all for the same token.*

## Inside the terminal

These screenshots were taken on December 9, 2026, without connecting a wallet. Market figures are snapshots, not live quotes.

| Trenches · Screen a launch | Stocks & Pre-IPO · Compare markets |
| --- | --- |
| ![Trenches with three launch stages, per-column search fields and holder and mint badges](docs/images/trenches-filtered-live.png) | ![Pre-IPO token cards above sector filters and a stock table with volume and liquidity columns](docs/images/stocks-preipo-live.png) |
| Each stage has its own search: `cat` narrows *Newly created* and `TIME` narrows *Graduated*. With Anti-Bot selected, you can still check the top ten holders' share, the developer's share and mint permissions on individual cards when those data are available. | Pre-IPO cards sit above a sector filter and tokenized-stock table. Compare volume with liquidity, then open a card or row in the same chart and ticket used for new launches. |

| Bubble Map · Inspect concentration | Intent Engine · Review the plan |
| --- | --- |
| ![NVDAx Bubble Map with a selected 5.1% holder and two other wallets highlighted](docs/images/bubble-map-selected-live.png) | ![Intent Engine shows a sample SOL-to-USDC sale, a failed live compile and disabled execution](docs/images/intent-live.png) |
| Open the map from the chart to see relationships a ranked holder list misses. Here the selected NVDAx holder had 5.1% of supply; with two wallets linked by a common funder, the group held 6.3%. | The preview interprets the sentence as **$50 worth of SOL** to sell for USDC, so you can check the amount and direction. Live compilation was unavailable in this capture: the price is sample data, execution was disabled and no trade was sent. |

For ongoing research, use **Explore** to filter tokens, **Wallet Tracker** to
follow activity at selected addresses, or **X Callouts** to see links from token
profiles alongside market headlines.

## Try it without placing a trade

1. In **Trenches**, open a token in the **About to graduate** column.
2. Compare the recent candles with the trades below them. Open **Bubble Map** and select a holder to inspect its share.
3. In the [Intent Engine](https://everytick.xyz/intent), enter `sell SOL $50 spot, no leverage` and choose **Compile**. Check that the plan says **$50 worth of SOL**, not 50 SOL; compiling sends no order.

## Know what you're looking at

**Markets and research.** Tokenized stocks carry issuer-specific rights, not
direct brokerage ownership. A Pre-IPO token does not guarantee private shares
or an IPO allocation. A Bubble Map link is a clue, not proof of common ownership.
Chart Ask requires a signed-in wallet, a supported stock or Pre-IPO token and
an enabled service. Check the sources behind an answer; a headline is not proof
of what caused a move. [More on markets and research](docs/features/MARKETS.md).

**Orders and funding.** Everytick builds a standard swap; your wallet signs it.
Intent needs a current live plan before execution. Take-profit and stop-loss
rules need an open terminal tab, current prices, a usable quote and a signing
wallet; they do not guarantee an exit. **Add funds → Card / Bank** offers
provider funding and a MoonPay link for Solana USDC. Availability, verification,
fees and limits depend on your region and the provider. [Wallet and trading details](docs/features/TRADING.md).

## Run locally

Use **Node.js 24 LTS** and npm. From the repository root, create the untracked
`.env.local` described in the [development guide](docs/DEVELOPMENT.md#run-locally), then:

```bash
npm ci --legacy-peer-deps
npm run dev
```

Open <http://localhost:3100/os>. The example uses **Solana mainnet**, not a
sandbox. Market panels depend on network access to RPC and data providers;
installing the app alone does not reproduce hosted feeds, paid Ask or provider funding.

## Repository guide

- [Architecture](docs/ARCHITECTURE.md) and [development](docs/DEVELOPMENT.md) — request flow, setup and tests.
- [HTTP routes](docs/API.md) — contracts for external callers, including legacy market data. For programmatic swaps, see the [versioned trading API](https://everytick.xyz/docs/trading-api).
- [Deployment and operations](docs/OPERATIONS.md) — health checks, live releases and rollback.
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md) — propose a change or report a vulnerability privately.

The [Superteam Korea hackathon submission](https://github.com/won-topiaa/everytick/releases/tag/v0.1.0-hackathon)
is the **Solana Venture track** snapshot. It includes the submitted deck; `main`
continues beyond that tag.
