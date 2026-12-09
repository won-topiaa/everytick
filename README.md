# Everytick

**Discover. Research. Trade. One Solana workspace.**

Everytick brings market discovery, charts, risk context and trading into one screen.
Follow a new meme token, research a tokenized stock or explore a Pre-IPO token without
rebuilding your workflow across separate tools.

**[Open the live alpha](https://everytick.xyz/os)** ·
[Read the docs](https://everytick.xyz/docs) ·
[See the source architecture](docs/ARCHITECTURE.md)

**Superteam Korea hackathon · Solana Venture track.** The judging build opens
directly into the terminal. No invitation or wallet is needed to explore.

## From an idea to a trade

| Step | What you do |
| --- | --- |
| **Discover** | Follow new launches in **Trenches**, from newly created tokens through graduation, or explore token and stock markets. |
| **Research** | Open a token to compare its chart, recent trades, holders and pools. On eligible stocks and Pre-IPO tokens, **Ask** can explain a selected chart period when the service is enabled. |
| **Trade** | Review the quote, slippage and fees before your wallet signs. Everytick builds the transaction; it does not hold a fiat balance or sign the standard swap for you. |

## Context before conviction

**Token risk** puts signals about the token, its holders and liquidity next to the market.
A score is a starting point for research, not a safety guarantee.

**Bubble Map** shows large holders and connections such as shared funding or transfers.
A connection is a clue to investigate, not proof of common ownership or wrongdoing.

**Chart Ask** lets a signed-in wallet ask about a listed stock or Pre-IPO company.
It is a separate service from the archived conversational Scout. Check the
underlying sources: an explanation is not proof of what caused a price move, and it is
not an instruction to trade.

## Different markets, different exposure

| Market | What to understand |
| --- | --- |
| Meme and other Solana tokens | Liquidity, holder concentration and token permissions can change quickly. |
| Tokenized stocks | You trade a token linked to a stock, not stock held directly in a brokerage account. Rights, restrictions and redemption depend on the issuer. |
| Pre-IPO tokens | You trade a token associated with a private company, not direct ownership of that company's shares or a guaranteed allocation in its IPO. |
| Perpetual futures | Leveraged price exposure, not ownership of the underlying asset. Funding payments and liquidation risk apply. |

Availability depends on the market, venue, issuer and your region. Check the specific
instrument before trading; a familiar company name does not make two products equivalent.

## Start with the live alpha

1. **Open the terminal.** Browse markets and research before connecting a wallet.
2. **Connect and fund a supported wallet.** Choose **Add funds → Card / Bank** for
   provider funding or the direct MoonPay link for Solana USDC. Payment methods,
   verification, fees and limits depend on the provider and your region.
3. **Review and approve.** On-ramp funds are still USDC, not a fiat trading balance.
   A standard swap still requires a wallet signature; keep SOL available for network fees.
   Perps may also require a venue margin account and a collateral deposit.

For a read-only walkthrough, open **Trenches**, choose a token and compare its
chart with **Bubble Map**. See [Fees](https://everytick.xyz/docs/fees) for trading costs.

> **Alpha software.** Features and market coverage can change. Research can be incomplete
> or stale, and trading can result in loss. Review what your wallet is being asked to sign.

## Repository guide

| Start here | What you'll find |
| --- | --- |
| [Development](docs/DEVELOPMENT.md) | Run locally, configure providers and check a change |
| [Architecture](docs/ARCHITECTURE.md) | Follow a request through the terminal, web process, worker and relay |
| [Markets and research](docs/features/MARKETS.md) | Trenches, stocks, chart Ask and what holder data can tell you |
| [Wallet and trading](docs/features/TRADING.md) | Funding, signatures, swap routing and venue collateral |
| [Deployment and operations](docs/OPERATIONS.md) | How GitHub submissions differ from live releases; health and rollback |
| [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) | Submit a change or report a security concern privately |

This submission preserves the running application's source, not its infrastructure
or provider accounts. Installing dependencies alone does not reproduce the hosted
feeds, paid research, wallet-provider configuration or regional payment eligibility.
