# Everytick

**Everytick is a live Solana trading terminal. In one screen you can find a token,
check who holds it and whether it looks risky, and review a swap before your own
wallet signs it.**

Trading a new Solana token usually means copying its address between a launch
site, a chart site, a holder explorer and a swap app. Everytick puts those steps
in one place, for memecoins as well as tokenized stocks and Pre-IPO tokens.

| At a glance | |
| --- | --- |
| Status | Live on Solana mainnet at [everytick.xyz](https://everytick.xyz/os), served from Frankfurt and Tokyo. Browsing needs no wallet. |
| Built for | Solana traders who screen new launches and tokenized stocks before buying |
| Custody | Non-custodial. The server builds unsigned transactions; the user's wallet signs and sends them. |
| Swaps | Routed through Jupiter; the ticket shows route, fee and price impact before signing. |
| Fee | 0.7% platform fee per swap, shown on the ticket before approval |
| Data | Solana RPC plus a Yellowstone gRPC stream that detects new launchpad mints as they are created |
| Stack | Next.js and TypeScript, `@solana/kit` and `@solana/web3.js`, Node.js 24 |
| Hackathon | Superteam Korea, Solana Venture track ([submission](https://github.com/won-topiaa/everytick/releases/tag/v0.1.0-hackathon)) |
| This repository | Server side only (API, research, Intent, relay, operations) with 1,098 tests. See [Source scope](#source-scope). |

## Why Everytick

- **Research and trade in one view.** A token's chart, recent swaps and the swap ticket sit side by side.
- **Screen launches early.** Trenches follows new tokens from creation to graduation, with holder concentration and mint permissions on each card. On-chain anti-bot filters flag wash trading, bundled developer wallets and repeat ruggers.
- **Stocks and Pre-IPO in the same terminal.** Tokenized stocks and Pre-IPO tokens open with the same chart, holders and ticket as any other token.
- **See linked holders.** Bubble Map shows which large holders were funded by the same wallet and how much they hold together.
- **Ask about the chart.** Select a period and ask what happened. Ask explains the chart data and searches market news, citing sources and dates.
- **Fund, trade and manage in place.** Create an embedded wallet or connect your own, add funds by card, Apple Pay or bank where available, and set optional take-profit and stop-loss rules.
- **Type a trade in plain words.** The Intent Engine turns an instruction such as `at $68 long SOL 5x $300` into a single- or multi-step plan you can review. It is a deterministic parser, not an LLM, and a preview never places an order.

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

## Terms used here

| Term | Meaning |
| --- | --- |
| Trenches | Board of newly launched tokens, grouped by stage: new, close to graduating, and migrated (graduated) |
| Graduation | When a launchpad token moves from its bonding curve to a regular liquidity pool |
| Mint permissions | Whether the creator can still mint more tokens or freeze holders' balances |
| Tokenized stock | A Solana token that tracks a listed share, such as NVDAx for NVIDIA |
| Pre-IPO token | A token linked to a private company's value; it does not give shares or IPO allocation |
| Swap ticket | The order panel showing the quote, route, fee and price impact before signing |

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

## Where the code is

The browser interface and chart engine are not published, but the server code behind each feature is:

| Feature | Server code |
| --- | --- |
| Swap quotes and unsigned transactions | [`features/spot/server/swap.ts`](features/spot/server/swap.ts), [`app/api/swap/`](app/api/swap), [`relay/server.mjs`](relay/server.mjs) |
| Launch detection for Trenches | [`features/spot/server/geyser.ts`](features/spot/server/geyser.ts), [`app/api/tokens/`](app/api/tokens) |
| Trenches anti-bot filters | [`features/trench/model/antibot.ts`](features/trench/model/antibot.ts) |
| Swap fee | [`features/fees/model.ts`](features/fees/model.ts) |
| Holders and Bubble Map | [`features/asset/server/holders.ts`](features/asset/server/holders.ts), [`features/asset/server/bubbles.ts`](features/asset/server/bubbles.ts) |
| Tokenized stocks and Pre-IPO | [`features/stocks/server/`](features/stocks/server), [`features/markets/server/preipo.ts`](features/markets/server/preipo.ts) |
| Intent Engine | [`features/intent/model/`](features/intent/model), [`app/api/swap/txi/compile/route.ts`](app/api/swap/txi/compile/route.ts) |
| Chart Ask (stock research answers) | [`features/ask/server/`](features/ask/server) |
| Wallet Tracker | [`features/wallet/server/watch.ts`](features/wallet/server/watch.ts) |

## Repository guide

- [Architecture](docs/ARCHITECTURE.md) and [development](docs/DEVELOPMENT.md) — request flow, setup and tests.
- [Intent Engine](https://everytick.xyz/intent) — try it live. Execution requires a matching, current live plan.
- [HTTP routes](docs/API.md) — contracts for external callers, including legacy market data. For programmatic swaps, see the [versioned trading API](https://everytick.xyz/docs/trading-api).
- [Deployment and operations](docs/OPERATIONS.md) — health checks, live releases and rollback.
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md) — propose a change or report a vulnerability privately.

The [Superteam Korea hackathon submission](https://github.com/won-topiaa/everytick/releases/tag/v0.1.0-hackathon)
is the **Solana Venture track** snapshot. It includes the submitted deck; `main`
continues beyond that tag.
