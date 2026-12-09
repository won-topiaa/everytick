# HTTP routes for outside callers

[Development guide](DEVELOPMENT.md) · [Operations](OPERATIONS.md)

The terminal does not call every route below, but market makers, keepers, the chart
service and another front end on the same back end may. Keep each route listed here
unless its outside callers have moved; `lib/apiroutes.test.ts` fails if one is removed.
Programmatic swaps use the separate [versioned trading API](https://everytick.xyz/docs/trading-api).

Most market routes read the legacy custom-program indexer in
`features/perps/server/indexer.ts`. The first request starts it; without `HELIUS_RPC`
it stays idle and these routes return empty or stale data. `market` accepts the symbol
(`BTC-USDC`), ticker, base or market account; when omitted, the first market is used.
An unknown market returns 404. Prices are USD unless a field says price units.

| Route | Response |
| --- | --- |
| `GET /api/markets` | Market configs (`tickUsd` = USD per price unit, `lotBase` = base per lot, `maxLeverage`, margin rates, slabs) with `stale`, plus whether the Ticking bridge and display feed are enabled |
| `GET /api/book?market=BTC-USDC` | Aggregated fast-path depth (FastBook and approved maker slabs); bid and ask prices in price units with `tickUsd` |
| `GET /api/trades?market=` | Up to 200 recent fills, newest first |
| `GET /api/candles?market=&interval=60\|300\|900\|3600\|14400\|86400&series=mark\|trade\|ticking` | Candles; `interval` is in seconds (1, 5 and 15 are read as minutes; others return 400). `mark` is the default. `ticking` needs `TICKING_BRIDGE` and otherwise returns no candles with the reason in `source` |
| `GET /api/summary` | Per-market index, mark, last, 24h change, high/low, volume and trade count, open interest, funding, margin rates, `stale` and `paused` |
| `GET /api/vault[?owner=]` | Vault state, NAV history, share-price returns and APY, program and token-vault addresses; with `owner`, that owner's VaultDeposit records as `mine`. Unconfigured without `VAULT_ACCOUNT` |
| `GET /api/stream?market=` | Server-sent events: market state, top 30 depth levels per side and up to 100 new trades, at most every 400 ms, with a keep-alive every 15 s. Per-IP rate and stream limits return 429 |
| `GET /api/fills?user=`, `GET /api/user?owner=`, `GET /api/liqmap?market=` | Fills for a User account; the owner's User accounts (502 if the lookup fails); liquidation-price map refreshed every 30 s. `user` and `owner` must be valid public keys (otherwise 400) |
| `GET /api/health` | Public `{ok}` with HTTP 200 or 503 for the current trading path; see [operations](OPERATIONS.md) |
| `POST /api/rpc` | Read-only JSON-RPC proxy, batches of 1–20. Allowed methods: getAccountInfo, getMultipleAccounts, getLatestBlockhash, getSignatureStatuses, getBalance, getTokenAccountsByOwner, getMinimumBalanceForRentExemption, simulateTransaction, getSlot, getFeeForMessage. Per-IP token bucket (`RPC_RATE_PER_SEC`, `RPC_BURST`; 20 and 60) |
| `POST /api/send` `{tx, wait?, until?}` | Accepts a base64 signed transaction and returns its signature. Rebroadcasts every `SEND_REBROADCAST_MS` (200) until confirmed or `SEND_TIMEOUT_MS` (20,000). `wait` holds the answer up to 3 s for `until` = `landed` or `confirmed` |
| `GET /api/send/status?sig=`, `GET /api/send/stats` | Status of a sent transaction (`wait` up to 10 s; answers from chain when this process did not take the send); receipt → landed and confirmed latency |
| `GET /api/ticking-fills-token?market=`, `GET /api/v1/display/trades/{history,stream}` | Ticking display integration, 404 unless `TICKING_ENABLED=1`. Token response: `{token, market, expires}`; see the token semantics below. History accepts `before` (slot) and `limit` (at most 100); the stream sends a snapshot and then trade deltas checked every 2 s |

The Ticking token endpoint reports `expires` as Unix epoch seconds, calculated as
`Math.floor(Date.now() / 1000) + 300`. This is response metadata, **not a
server-enforced lifetime**. The token is the fixed string `td_m_<symbol>`, with no
embedded expiry or signature. History and stream use `marketFrom` in
`features/perps/server/display.ts` to read `market` from the query first, or extract
the symbol from `Authorization: Bearer td_m_<symbol>`. They do not check token
issuance or expiration, so passing the reported `expires` time does not invalidate
the token. It is a market selector, not an authentication credential.

When the invitation gate is enabled, `POST /api/rpc` and `POST /api/send` also require
an alpha pass. Request size limits apply to both POST routes.
