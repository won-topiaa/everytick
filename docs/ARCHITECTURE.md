# Architecture

[Repository guide](../README.md#repository-guide) · [Local setup](DEVELOPMENT.md)

The judging terminal is a Next.js App Router application. Opening `/os` renders
[`TrenchTerminal`](../features/trench/TrenchTerminal.tsx) from the
[page entry point](../app/os/page.tsx). Selecting a token opens its chart,
research panels and order ticket in the same terminal. The
[in-app documentation](../features/docs/content.ts) also covers the wider product,
including board and block interfaces; it is not the route map for `/os`.

| Component | Responsibility |
| --- | --- |
| Browser | Renders discovery and charts, requests quotes and asks the connected wallet to sign. See the [trade view](../features/trench/TrenchTradeView.tsx). |
| Web | Serves pages and the latency-sensitive market, account and order paths. Starts the trading relay as a child process. |
| Worker | Handles heavier jobs such as token discovery, trade history, news and wallet data. The [nginx configuration](../deploy/nginx-everytick-xyz.conf) routes selected API paths to the worker. |
| Relay | A separate [Node process](../relay/server.mjs) that builds venue transactions and listens on loopback. It is not the wallet. |

[Role selection](../lib/server/role.ts) and [startup](../instrumentation.ts)
are shared between deployments: one build runs as separate web and worker
processes in production; an unset role runs both sets of duties locally.
Some history and accounting data are stored on disk, including the
[points database](../features/points/server/db.ts) and [Ask budgets](../features/ask/server/budget.ts).
These databases are not part of a GitHub Release.

## Follow a spot swap

1. The trade view requests a quote for a token pair, amount and slippage from
   the [quote route](../app/api/swap/quote/route.ts). Without a usable route
   the flow stops before signing.
2. The [swap client](../features/spot/swapclient.ts) builds transaction bytes
   for that quote and wallet. The connected wallet signs; the standard ticket
   submits the signed bytes to Solana. A quote is not a receipt.
3. Programmatic clients use a separate [versioned trading API](https://everytick.xyz/docs/trading-api).
   Its [build route](../app/api/tx/v1/swap/build/route.ts) returns an unsigned
   transaction; its [send route](../app/api/tx/v1/send/route.ts) expects one
   that has already been signed.

Solana RPC, venue liquidity, market feeds and optional paid providers are
external dependencies. A working page does not guarantee a current quote, an
available on-ramp, or a successful trade. See [operations](OPERATIONS.md) for
what the health check actually measures.
