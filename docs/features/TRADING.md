# Wallet, funding and trading

[Repository guide](../../README.md#repository-guide) · [Markets and research](MARKETS.md)

## Add funds

The [account sheet](../../features/os/AccountSheet.tsx) offers three distinct paths:

| Tab | What happens |
| --- | --- |
| **Card / Bank** | Opens the wallet provider's funding flow when available. The direct MoonPay link requests USDC on Solana for the connected address. Only supported regions and payment methods qualify; eligibility, identity checks, limits and fees are set by the provider. |
| **Other chain** | Hands off to an external bridge with the destination wallet and Solana USDC selected. Verify the source chain, recipient and quoted fees there. |
| **Solana QR** | Shows the connected Solana address for an on-chain transfer. Check the network and address before sending. |

The fiat on-ramp is a handoff, not a fiat account at Everytick. The
[Privy integration](../../features/wallet/privy.tsx) is optional; a local build
does not recreate provider onboarding or determine regional eligibility.

## Who signs?

For a standard spot swap, the app requests a route, builds the transaction for
the connected address and passes it to the wallet for signing. The signed
transaction is then submitted to Solana. With an external wallet, review the
wallet prompt. An embedded wallet can sign without a separate popup, so review
the asset, amount, slippage and fees in the ticket before acting.

On `/intent`, the instant local result is a **preview**, not an executable
order. Only the matching live compile enables execution. Edit the prompt or
wait 30 seconds from the request and a new compile is required; retry if live
market data was unavailable. A spot sale such as `sell SOL $50 spot, no leverage`
sells **$50 worth** of the token at the compiled price, rounded down to whole
base units. The later swap quote determines the expected proceeds.

In split web/worker deployments, Intent compilation reads current market marks
from the web process, not the worker's disk-only market list. An unavailable
feed must not extend an expired cached snapshot into an executable plan.

In the Trench ticket, the dollar balance includes wallet USDG and free margin;
it is not all spendable USDC. When funding a USDC buy requires a conversion or
withdrawal, the app checks the resulting wallet USDC before preparing the buy.
If the holdings service is unavailable, the last confirmed figures stay visible
for that wallet. Orders wait for a successful balance refresh.

For scaled shares, a 100% sale uses the held base units, not the displayed
share count. Automatic exits use the same units. If a watched token drops out
of the list, the exit monitor requests its price again; a failed sample cannot
trigger a sale.

Self-custody does not remove venue risk. A spot token can lose liquidity;
perpetuals use venue collateral and can be liquidated. USDC in a wallet is not
automatically margin at a venue. Keep SOL for applicable network fees. See the
product guides to [custody](https://everytick.xyz/docs/custody),
[fees](https://everytick.xyz/docs/fees) and [perpetuals](https://everytick.xyz/docs/perps).
