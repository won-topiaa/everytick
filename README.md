# everytick-web

Source-available Trade + Vault frontend for **everytick**, the fully on-chain perp DEX on Solana devnet
(program `7AY437YN1dupEhyahmKAQ6KTRm4nVx52BdyVzTcJbuRZ`). It reproduces the look of the earlier compiled-only build
(same stylesheet, fonts and class names) on Next.js 15 (app router, `output: "standalone"`).

## What is in here

| Path | What |
|---|---|
| `app/page.tsx`, `app/vault/page.tsx` | Trade page and Vault page (client-rendered) |
| `components/` | UI: market selector, stats bar, chart (lightweight-charts), order book / trades, order panel, positions / orders / fills / funding, account card with Deposit / Withdraw and 1-Click Trading, vault |
| `features/perps/model/everytick-sdk.ts` | copy of `hlbase/sdk/ts/everytick.ts` (hl-perf) |
| `features/perps/model/chain.ts` | deployment config, extra decoders, `set_delegate` (42), `vault_deposit` (53), `vault_withdraw` (54), fill-event parser |
| `lib/deployment.json` | public addresses of the devnet deployment (from `hl_state.json`: markets, fast books, aggs, mint, pool vault, vault PDA, maker slab) |
| `features/perps/server/indexer.ts` | in-memory indexer started from `instrumentation.ts` |
| `features/perps/server/sender.ts` | transaction relay with rebroadcast and latency stats |
| `app/api/*` | HTTP API (below) |
| `scripts/` | `assemble.sh` (copy static into the standalone dir), `run-local.sh`, `release.sh`, `send-test.mjs`, `relay-check.mjs`, `sim-take-check.mjs` |

### Server indexer
- Polls all 50 market accounts, 50 FastBooks and the approved maker slabs with `getMultipleAccounts` every 400 ms
  (`INDEXER_POLL_MS`), oracle aggregate accounts every 2 s.
- `logsSubscribe` (mentions = program) over the Helius websocket; parses `Program data:` fill events
  (EVENTS_FAST_FILL 6, EVENTS_FAST_BATCH 7, EVENTS_FILL 1). Fast fills do not name the market, so the transaction is read
  once to find the FastBook. On a cold start it backfills recent fills of books with `fills > 0`.
- Candles 1m/5m/15m/1h/4h/1D from the on-chain mark price (series `mark`) and from fills (series `trade`); 24h stats,
  recent trades, liquidation map (every User account via `getProgramAccounts`, SDK `liquidationPrice`, every 30 s), vault
  NAV-per-share snapshots (every 60 s). Persisted to `DATA_DIR` (JSON) every 30 s.

### API
| Route | |
|---|---|
| `GET /api/markets` | market configs (`tickUsd` = USD per price unit, `lotBase` = base per lot, IMR-capped leverage, slabs) |
| `GET /api/book?market=BTC-USDC` | aggregated fast-path depth (`fastDepth` over FastBook + maker slabs), prices in price units |
| `GET /api/trades?market=` | recent fills |
| `GET /api/candles?market=&interval=60\|300\|900\|3600\|14400\|86400&series=mark\|trade\|ticking` | |
| `GET /api/summary` | per-market last / mark / index / 24h change, high/low, volume, OI, funding |
| `GET /api/vault[?owner=]` | vault state, NAV, share price, returns and APY from snapshots, on-chain proof, owner's VaultDeposit |
| `GET /api/stream?market=` | SSE: market state, depth, new trades (≤ every 400 ms) |
| `GET /api/fills?user=`, `GET /api/user?owner=`, `GET /api/liqmap?market=`, `GET /api/health` | |
| `POST /api/rpc` | JSON-RPC proxy to Helius, allowlist: getAccountInfo, getMultipleAccounts, getLatestBlockhash, getSignatureStatuses, getBalance, getTokenAccountsByOwner, getMinimumBalanceForRentExemption, simulateTransaction, getSlot; per-IP token bucket |
| `POST /api/send` `{tx: base64}` | returns the signature at once; forwards with `skipPreflight`, rebroadcasts every 400 ms until confirmed or 20 s |
| `GET /api/send/status?sig=`, `GET /api/send/stats` | status; receive → confirm latency p50 / p90 |
| `GET /api/ticking-fills-token`, `GET /api/v1/display/trades/{history,stream}` | Ticking integration (off unless `TICKING_ENABLED=1`) |

### Trading
#### Chart indicators

The searchable Indicators menu contains 51 studies. Existing saved identifiers (`ema`, `ema:50`, etc.)
are unchanged. "On chart" edits the lookback of single-period studies; identical overlays share a drawing
and each oscillator has a scrollable pane. The 32 OHLCV additions are:

| Studies | Default parameters |
|---|---|
| Hull MA, DEMA, TEMA | 9 closes; HMA floors half-length and rounds square-root length |
| VWMA, Smoothed MA (SMMA/RMA) | 20 base-volume-weighted closes; Wilder 7 closes |
| MA Ribbon, MA Cross, EMA Cross | SMA 20/50/100/200; SMA 9/21; EMA 9/26 with cross markers |
| Ichimoku Cloud | 9/26/52, displacement 26 (inclusive Pine offsets +25/-25), cloud fill |
| Supertrend | Wilder ATR 10, multiplier 3, separated up/down lines |
| Pivot Points Standard | Traditional P and R1–R5/S1–S5, latest 15 periods, Auto UTC day/week/month |
| Pivot Points High Low, Williams Fractals | 10 left/right; 2 left/right (equal-price frontier up to 4 extra right bars) |
| Linear Regression Channel | Last 100 closes, ±2 residual standard deviations (divisor n−1), redraws latest window |
| Williams Alligator | Median-price SMMA 13/8/5, offsets +8/+5/+3 |
| Zig Zag | 5% reversal, 10 pivot legs (5 each side), confirmed pivots only, latest leg can redraw |
| VWAP Auto Anchored | HLC3 × base volume, latest Auto UTC calendar period only |
| Stochastic RSI, Awesome Oscillator, Momentum | 14/14/3/3; median-price SMA 5−34 histogram; close change over 10 bars |
| TRIX, True Strength Index, Ultimate Oscillator | Triple EMA 18 of log close, change ×10,000; EMA 25/13 with signal 13; 7/14/28 weighted 4/2/1 |
| Bollinger %B, Bollinger BandWidth, Standard Deviation | 20 closes, population deviation, BB multiplier 2, width in percent |
| Vortex, RSI Divergence | 14; RSI 14, oscillator pivots 5/5, regular divergences 5–60 bars apart |
| Historical Volatility | 10 log returns, population deviation ×100×sqrt(365/per), per=1 for daily/intraday and 7 otherwise |
| Accumulation/Distribution, Chaikin Money Flow | Cumulative base-volume money flow; 20-bar money flow / base volume |
| Volume MA | SMA 20 of the existing volume pane's display units, without duplicating bars |

Definitions follow the [TradingView built-in indicator reference](https://www.tradingview.com/support/folders/43000587405-technical-indicators/).
New EMA-based studies use first-value EMA seeding; existing EMA/MACD retain their original SMA seed for
saved-chart compatibility. TRIX uses the built-in Pine log-change convention rather than percentage
change of a smoothed raw price. Explicit null gaps restart recursive state and suppress incomplete windows;
undefined ratios (zero volume/range) remain gaps, not invented neutral values. Live-bar values can change.
Pivots/fractals/divergences are backpainted only once the required right bars exist, not real-time entry signals.
Perpetual and token candle APIs preserve base volume in the `bv` column, including paged history. A live
partial candle cannot reduce already loaded base volume. Older feeds without it display a missing-volume
notice for the new base-volume studies rather than substituting quote volume.

Calendar pivots use **chart bars and UTC**, not TradingView's separate daily/settlement feed or exchange
sessions. A partial first anchor or an anchor with missing bars is not used. Auto VWAP requires uninterrupted
history from its current calendar anchor. Pan into the right margin to inspect displaced cloud/alligator values.
Missing anchor history is reported on the chart instead of silently using a partial period. Load older history
as needed. VWAP Auto uses session/month/quarter/year/decade for intraday/1D/2–10D/11–60D/longer frames.
Historical Volatility retains TradingView's daily/weekly annualization convention, not intraday realized
volatility scaled by seconds.

Volume Profile (visible/fixed/session) is deferred: chart OHLCV alone does not contain intrabar volume-at-price,
and distributing it across the candle range would fabricate that distribution. Volume Delta and Cumulative
Volume Delta are also deferred: `Bar` has base/quote volume but no historical taker-buy/sell breakdown.
The existing live CVD layer is not a substitute for full historical taker volume. Manual VWAP anchors,
exchange calendars, alternate pivot types, and projected Zig Zag legs are not included in this stage.

The chart's **Fibonacci** button opens four drawing tools. Tap anchors on mobile or click on desktop
(dragging can also place the first two anchors); select the cursor to move a drawing or drag its handles.

| Tool | Anchors and levels |
|---|---|
| Fibonacci retracement | Two anchors; the existing 0, .236, .382, .5, .618, .786, 1 price levels. |
| Trend-based Fibonacci extension | Start A, end B, then pullback end C; levels at C + (B - A) times the ratio. |
| Fibonacci channel | Two base-line anchors, then a width anchor; parallel lines at Fibonacci multiples of that width. |
| Fibonacci time zone | Two different times; vertical lines at 0, 1, 2, 3, 5, 8, 13, ... multiples of their chart spacing. |

Extensions and channels include .236, .382, .5, .618, .786, 1, 1.618, 2.618, 3.618 and 4.236, plus the zero line.
Retracements and extensions calculate levels in price, then use the chart's linear or logarithmic price scale;
channels stay parallel on either scale. Drawings keep the usual color, lock, delete, undo/redo, copy/paste and
per-market local storage behavior. `Alt+F` still selects retracement directly; `Esc` cancels pending anchors.

- Taker orders are `take_fast` (IX 66) IOC against the approved maker slabs. Market = mark ± slippage limit; Limit = IOC
  at the given price (nothing rests on the book: the fast path has no resting orders and no shards are deployed).
- Pre-trade preview walks the live depth (levels crossed, average / worst price, slippage vs mark, fee) and runs
  `simulateTransaction` on the exact transaction (signed by the session key when 1-Click is on) and shows the filled
  quantity read from the program's fill events.
- 1-Click Trading: a session keypair in `localStorage`; one wallet transaction creates the delegate record
  (seeded, 88 B), calls `set_delegate` (IX 42: delegate, expiry slot, max lots per order) and funds the session key with
  0.01 SOL for fees. Orders are then signed in the browser by the session key and posted to `/api/send`; no wallet popup.
  Compute budget: price `NEXT_PUBLIC_CU_PRICE` (default 50,000 µlamports), limit 60k CU per take.
- New User accounts are created at `createWithSeed(wallet, "everytick-user-0", program)`; existing accounts of the wallet
  are found with `/api/user`.

## Environment

| Variable | Default | |
|---|---|---|
| `HELIUS_RPC` | — (required) | Helius devnet HTTPS URL with API key. Server-only; never sent to the browser. |
| `HELIUS_WS` | derived (`https`→`wss`) | websocket URL for `logsSubscribe` |
| `VAULT_ACCOUNT` | unset | Vault account (state.rs `Vault`). Unset → the Vault page shows "No vault configured". |
| `DATA_DIR` | `./data` | indexer persistence |
| `PORT` / `HOSTNAME` | 3000 / 0.0.0.0 (Next) | use `PORT=3100` |
| `INDEXER_POLL_MS`, `INDEXER_AGG_MS`, `LIQMAP_MS`, `VAULT_SNAPSHOT_MS` | 400, 2000, 30000, 60000 | |
| `RPC_RATE_PER_SEC`, `RPC_BURST` | 20, 60 | `/api/rpc` per-IP bucket |
| `SEND_REBROADCAST_MS`, `SEND_TIMEOUT_MS` | 400, 20000 | relay |
| `TICKING_BRIDGE` | unset | Ticking candle bridge base URL (`{bridge}/hyperliquid/candles?market=HL-<ticker>`); adds the "Ticking" chart series. No external call when unset. |
| `TICKING_ENABLED` | unset | `1` enables `/api/ticking-fills-token` and the `/api/v1/display/trades/*` feed for the Ticking chart service |
| `NEXT_PUBLIC_CU_PRICE` | 50000 | build-time; priority fee in µlamports |
| `NEXT_PUBLIC_LARGE_TRADE_USD`, `NEXT_PUBLIC_WHALE_TRADE_USD` | 250, 1000 | build-time; chart markers (large also adapts to the top 20 % of fills) |

## Build and run

```bash
npm ci
npm run build                     # next build (standalone)
./scripts/assemble.sh             # copy .next/static and public into .next/standalone
HELIUS_RPC="$(cat ~/.helius_rpc)" PORT=3100 HOSTNAME=127.0.0.1 node .next/standalone/server.js
# or: ./scripts/run-local.sh (reads HELIUS_FILE, default /home/claude/.helius_rpc)
```

## Deploy

1. `npm run release` → `../everytick-web-release.tgz` (standalone server + `.next/static` + `public`; no secrets, no data).
2. On the host: `mkdir -p /opt/everytick-web && tar xzf everytick-web-release.tgz -C /opt/everytick-web`.
3. Run with Node 20+: `cd /opt/everytick-web && HELIUS_RPC=... PORT=3100 DATA_DIR=/var/lib/everytick-web node server.js`
   (systemd unit: `Environment=` lines or an `EnvironmentFile=` readable only by the service user).
4. Put it behind a reverse proxy that passes `X-Forwarded-For` (rate limiting is per client IP) and does not buffer SSE
   (`/api/stream`; the route sends `X-Accel-Buffering: no`).

## Tests / checks
- `BASE=http://127.0.0.1:3100 node scripts/relay-check.mjs` — proxy allowlist, rate limit, relay rebroadcast/expiry.
- `BASE=... HELIUS_RPC=... node scripts/send-test.mjs 10` — throwaway keypair: airdrop, init_user, set_delegate,
  session-signed take_fast through `/api/send`, latency stats (needs a working devnet airdrop).
- `node scripts/sim-take-check.mjs` — simulates a take_fast for an existing account through `/api/rpc` (no keys).
