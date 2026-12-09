# Everytick

Everytick is a Solana trading terminal for people following new token launches,
tokenized stocks and Pre-IPO markets. Pick a token once: its chart, trades,
holders, liquidity pools and swap ticket stay together. You can investigate a
price move without copying the mint address between a scanner, a chart and a swap app.

**[Open the terminal — no wallet needed to browse](https://everytick.xyz/os)** ·
[Pitch deck (PDF)](https://github.com/won-topiaa/everytick/releases/download/v0.1.0-hackathon/everytick-pitch-en.pdf) ·
[Product docs](https://everytick.xyz/docs)

![NVDAx candlestick chart above recent swaps, with the swap ticket on the right and no wallet connected](docs/images/nvdax-terminal.png)

*The live terminal on December 9, 2026. NVDAx is an example; the market figures change.*

## What you can do

| Task | In the terminal |
| --- | --- |
| Discover markets | Follow launches through graduation in **Trenches**, filter tokens in **Explore**, or browse **Stocks & Pre-IPO**. |
| Research a token | Compare candles, trades and pool liquidity. Inspect holder connections in **Bubble Map** or ask about a selected chart period with **Chart Ask**. |
| Follow activity | **Wallet Tracker** shows recent activity for addresses you follow. **X Callouts** pairs X links from token profiles with market headlines. |
| Plan a trade | Use the **Intent Engine** to turn a sentence into a plan for review, or go straight to a token's swap ticket to inspect its quote, fees and slippage. |

## Try it without placing a trade

1. In **Trenches**, open a token in the **About to graduate** column.
2. Compare the last few candles with the trades below them. Open **Bubble Map** to see which large holders are connected by transfers or a shared funding wallet.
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
