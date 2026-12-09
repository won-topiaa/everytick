# Development guide

[Back to Everytick](../README.md)

This guide describes the checked-in application, not the complete hosted alpha.
The stack is Next.js 15 (App Router), React 19, TypeScript, Solana SDKs and
lightweight-charts. The build uses Next.js standalone output.

## Before you start

- Use **Node.js 24 LTS** and npm. Server modules use the built-in `node:sqlite`.
- You need network access to the market-data and Solana RPC providers. Provider
  availability, authentication and rate limits affect what works locally.
- Use a writable local data directory. Do not copy production data, credentials or
  wallet keys into this checkout.

There is no self-contained offline demo or one-command replica of the hosted service.
Without the relevant services, some panels will be empty or report errors.

## Run locally

This repository publishes the server side only. The browser interface and chart
engine are not included, so `npm run dev` and `npm run build` do not produce the
terminal; use <https://everytick.xyz/os> to try it.

From the repository root, install from the lockfile with the same peer-dependency
mode as the production installer, then run the checks below:

```bash
npm ci --legacy-peer-deps
```

## Checks

```bash
npm test
```

This runs the checked-in TypeScript tests under `features/` and `lib/` using Node's
test runner. Some modules that depend on the unpublished chart engine are not
self-contained here.

## Repository map

| Path | What to look for |
| --- | --- |
| `features/trench/` | Discovery boards and trade models |
| `features/ask/`, `features/scout/` | Stock and Pre-IPO Ask; separate deterministic Scout research |
| `features/markets/`, `features/spot/`, `features/asset/` | Discovery, token swaps, holders, Bubble Map and research |
| `features/perps/`, `features/wallet/` | Perps integrations, accounts and wallet approval flows |
| `features/docs/content.ts` | In-app documentation served at `/docs` |
| `app/api/`, `lib/server/` | API routes and server helpers |
| `instrumentation.ts`, `relay/server.mjs` | Startup tasks and unsigned transaction construction |
| `scripts/` | Build assembly, diagnostics and browser checks |

For the hosted trading API, see the [product API documentation](https://everytick.xyz/docs/trading-api).
Do not treat every internal `/api/*` route as a stable public API. Routes that outside
callers already use are listed in [HTTP routes for outside callers](API.md).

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
