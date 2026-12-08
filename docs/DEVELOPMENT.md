# Development guide

[Back to Everytick](../README.md)

This guide describes the checked-in application, not the complete hosted alpha.
The stack is Next.js 15 (App Router), React 19, TypeScript, Solana SDKs and
lightweight-charts. The build uses Next.js standalone output.

## Before you start

- Use **Node.js 24 LTS** and npm. Server modules use `node:sqlite`; the old README's
  Node.js 20 guidance is no longer sufficient.
- You need network access to the market-data and Solana RPC providers. Provider
  availability, authentication and rate limits affect what works locally.
- Use a writable local data directory. Do not copy production data, credentials or
  wallet keys into this checkout.

There is no self-contained offline demo or one-command replica of the hosted service.
Without the relevant services, some panels will be empty or report errors.

## Run locally

From the repository root:

```bash
npm ci
```

Create an untracked `.env.local` with this starting configuration:

```dotenv
DATA_API_URL=https://perp-api.phoenix.trade
SOLANA_RPC=https://api.mainnet.solana.com
DATA_DIR=./data
WEB_URL=http://127.0.0.1:3100
```

Leave `ET_ROLE` unset for local development (see [Configuration](#configuration)).

`DATA_API_URL` is the Phoenix market-data API used by the current perps integration;
it is also required by the transaction-builder process. The public Solana RPC endpoint
is a starting point, not a production recommendation.

```bash
npm run dev
```

Open <http://localhost:3100/os>. Local documentation is at <http://localhost:3100/docs>.
The development command selects port 3100. To stop it, press Ctrl+C.

**Local does not mean devnet.** The configuration above uses Solana mainnet.
Connecting a wallet can lead to real transactions and costs. Do not use a funded
production wallet for development, and do not run transaction scripts casually.
Changing only the RPC URL does not move venue integrations to another network.

## Configuration

| Variable | Purpose and default |
| --- | --- |
| `DATA_API_URL` | Required by the current Phoenix market-data integration and transaction builder. |
| `SOLANA_RPC` | Server-side RPC endpoints, comma-separated. The shared RPC client falls back to public mainnet when neither this nor `HELIUS_RPC` is set. The transaction builder reads `SOLANA_RPC` separately. |
| `HELIUS_RPC` | Optional priority endpoint for the shared RPC client; required by some legacy devnet paths. Keep credential-bearing URLs server-side. |
| `HELIUS_WS` | For paths using the Helius WebSocket helper; otherwise derived from `HELIUS_RPC`. |
| `DATA_DIR` | Writable persistence directory. Set it explicitly: not every module has the same fallback. |
| `ET_ROLE` | Leave unset locally: the process then runs as `all` (web and worker). Setting any value, including `all`, makes some server modules assume a split deployment with the web process on port 3110. |
| `WEB_URL` | Base URL some server modules use to call this app's own routes. Without it they assume port `PORT` or 3000, so set it to `http://127.0.0.1:3100` for `npm run dev`. |
| `NEXT_PUBLIC_PRIVY_APP_ID` | Optional, build-time Privy app ID. Provider-backed login/funding needs a correctly configured provider app; this is not a server secret. |
| `PORT`, `HOSTNAME` | Standalone server binding. Set explicitly when starting a build; `npm run dev` already sets port 3100. |
| `APP_ROOT` | Root used to locate `relay/server.mjs`. Set to the checkout root when running the standalone build below. |

Never put private keys, provider secrets or credential-bearing RPC URLs in
`NEXT_PUBLIC_*` variables. `.env` and `.env.*` are ignored by Git; keep them untracked.

### Limits of this snapshot

- The current terminal is `/os`. Older `/trade` links redirect there.
- `instrumentation.ts` starts background services and a transaction-builder child
  process. A missing `DATA_API_URL` causes that child to exit and restart.
- Token discovery, holder relationships, research, swap routing and other integrations
  can require additional data services or provider configuration. The configuration
  above is not a complete setup for every block.
- The source includes Ask UI, but `next.config.mjs` rewrites `/api/agent/*` to an
  archived endpoint returning HTTP 410. Do not expect hosted Scout/Ask behavior locally.
- The wallet code includes optional provider funding, but this snapshot does not
  document a standalone partner USDC fiat on-ramp. A package dependency alone does
  not establish that an integration is usable.

## Build and run the standalone app

Keep the same local configuration in place, then run from the checkout root:

```bash
npm run build
./scripts/assemble.sh
APP_ROOT="$PWD" DATA_DIR="$PWD/data" PORT=3100 HOSTNAME=127.0.0.1 npm start
```

`assemble.sh` copies `public/`, `.next/static/` and selected native dependencies into
`.next/standalone/`. It replaces the existing assembled assets and removes any data
directory inside the standalone output; keep persistent data outside it.

The command above deliberately keeps the checkout available: the startup code spawns
`relay/server.mjs` from `APP_ROOT`. Copying only `.next/standalone/` to another machine
is not a complete deployment recipe. Likewise, `npm run release` creates an archive
in the parent directory but does not by itself package every supporting service.
No deployment credentials or production infrastructure are needed to read this guide.

## Checks

```bash
npm test
```

This runs the checked-in TypeScript tests under `features/` and `lib/` using Node's
test runner. `npm run build` additionally checks the production build.

Browser scripts such as `npm run feel` expect a running application and may exercise
interactive flows. Review each script and its dependencies before running it.

## Repository map

| Path | What to look for |
| --- | --- |
| `app/os/page.tsx`, `features/os/` | Terminal entry point, boards and Ask UI |
| `features/workspace/`, `ui/` | Workspace blocks and shared interface code |
| `features/charts/` | Chart rendering, data feeds and history |
| `features/markets/`, `features/spot/`, `features/asset/` | Discovery, token swaps, holders, Bubble Map and research |
| `features/perps/`, `features/wallet/` | Perps integrations, accounts and wallet approval flows |
| `features/docs/content.ts` | In-app documentation served at `/docs` |
| `app/api/`, `lib/server/` | API routes and server helpers |
| `instrumentation.ts`, `relay/server.mjs` | Startup tasks and unsigned transaction construction |
| `scripts/` | Build assembly, diagnostics and browser checks |

For the hosted trading API, see the [product API documentation](https://everytick.xyz/docs/trading-api).
Do not treat every internal `/api/*` route as a stable public API.

## Legacy devnet code

The earlier README described a custom devnet perps deployment, its vault and an
in-memory indexer. Those components are not the current terminal's setup instructions.
Useful source references remain:

| Path | Legacy purpose |
| --- | --- |
| `features/perps/model/everytick-sdk.ts` | Custom-program client |
| `features/perps/model/chain.ts`, `lib/deployment.json` | Instructions, decoders and deployment addresses |
| `features/perps/server/indexer.ts` | Custom-program polling, fill events and persisted snapshots |
| `features/perps/server/sender.ts` | Signed-transaction submission and rebroadcast |

Legacy fast-path limit orders were immediate-or-cancel, not resting orders.
Legacy 1-Click Trading used a browser-stored session key and an on-chain delegate;
it must not be confused with the hosted terminal's standard wallet-approved swaps.

`scripts/send-test.mjs` requests an airdrop, creates accounts and submits transactions.
`scripts/relay-check.mjs` submits a transaction and exercises rate limits.
`scripts/sim-take-check.mjs` contains a fixed local endpoint and legacy account inputs.
These are not general smoke tests for the live alpha; inspect and adapt them only in
an explicitly isolated, correctly configured devnet environment.
