# Everytick

**Discover. Research. Trade. One Solana workspace.**

Everytick brings market discovery, charts, risk context and trading into one screen.
Follow a new meme token, research a tokenized stock or explore a Pre-IPO token without
rebuilding your workflow across separate tools.

**[Open the live alpha](https://everytick.xyz/os)** ·
[Read the docs](https://everytick.xyz/docs) ·
[First steps](https://everytick.xyz/docs/first-steps)

## From an idea to a trade

| Step | What you do |
| --- | --- |
| **Discover** | Follow new launches in **Trenches**, from newly created tokens through graduation, or explore token and stock markets. |
| **Research** | Read the chart alongside liquidity, holder concentration and token-risk context. Use chart **Ask** to investigate a move, with news or company filings as sources when relevant and available. |
| **Trade** | Review the quote, price impact, slippage and fees, then approve the transaction in your wallet. Token swaps and perpetual futures have different risks and funding requirements. |

Arrange charts, research and order tickets as **blocks** on a **board**: a saved workspace
for the way you trade. Keep the context you need beside the action you are considering.

## Context before conviction

**Token risk** puts signals about the token, its holders and liquidity next to the market.
A score is a starting point for research, not a safety guarantee.

**Bubble Map** shows large holders and connections such as shared funding or transfers.
A connection is a clue to investigate, not proof of common ownership or wrongdoing.

**Chart Ask** helps turn a selected chart range into a research question. Check the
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
2. **Connect and fund a supported wallet.** In supported regions, the hosted alpha's
   partner fiat on-ramp offers a path to USDC without a separate exchange purchase and
   manual withdrawal. Provider eligibility, verification, fees and limits apply.
3. **Review and approve.** On-ramp funds are still USDC, not a fiat trading balance.
   A standard swap still requires wallet approval; keep SOL available for network fees.
   Perps may also require a venue margin account and a collateral deposit.

Read [First steps](https://everytick.xyz/docs/first-steps) for the terminal walkthrough
and [Fees](https://everytick.xyz/docs/fees) for current trading costs.

> **Alpha software.** Features and market coverage can change. Research can be incomplete
> or stale, and trading can result in loss. Review what your wallet is being asked to sign.

## For developers

This repository contains the Next.js application and supporting server code. It includes
the board-based terminal, market and chart integrations, token research, wallet flows and
older devnet trading components.

**The hosted alpha and this source snapshot are not a feature-parity promise.** Some
features need external services, provider credentials or deployment configuration.
The hosted USDC on-ramp is not a documented standalone integration in this snapshot;
Scout/Ask API requests are explicitly archived here.

Use the [development guide](docs/DEVELOPMENT.md) for local setup, environment variables,
build commands, repository layout and legacy limitations. Installing the dependencies
alone does not reproduce the live service.
