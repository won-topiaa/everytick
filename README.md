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

### Asset chart switching
The `/os` asset chart's symbol menu works in the header and fullscreen. Stocks and Pre-IPO keep their equity
catalog; other DEX tokens use the existing trending/live catalog with the active shield filters and a starred tab.
The token ticker dock shows the current token, then available starred tokens, then popular tokens (up to eight).
Browser regression check: `node scripts/check-asset-switch.mjs http://127.0.0.1:3202 OUTPUT_DIR` against a local
production build. Its alpha-pass and market fixtures are browser-only; screenshots use fixture prices.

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
Token candles and `/api/tokens/:mint/stream` use the same Node Yellowstone tape:
pool-side integer balance deltas, scaled-UI amounts, outlier admission and volume-weighted
OHLC (`features/spot/model/tapebars.ts`). Jupiter/Gecko supply older history; unavailable
history is retried, not replaced with Rust spotfeed OHLC or unadjusted prints. Those aggregates
contain mispriced route legs whose original prints cannot be recovered from OHLC; they caused
intermittent cbBTC wick spikes when reference history was unavailable (2026-12-07).
Rust spotfeed remains a pool-discovery hint only. This intentionally uses Node's 25ms stream
coalescing rather than Rust's 8ms fast path. MCap scaling, Log, studies and trade markers
continue to consume the same canonical prices.

Large-trade circles sit 6px clear of candle wicks: sells above the high and buys below the low.
Amount labels stay outward (sell above, buy below) and are omitted when space is unavailable;
the tooltip retains the execution price and amount. Size tiers, same-side aggregation and compact-plot
scaling are unchanged.

#### Chart indicators

The Indicators menu contains 123 studies. Search by name, abbreviation or description, filter by
category, or star a study and choose **Favourites**. Add a study twice for independent instances.
In **On chart → Settings**, edit formula inputs, price source (where meaningful), plot visibility,
colour, stroke width and oscillator reference levels. Save applies the settings to that instance only.
The original 19 studies and the following 32 Stage 1 studies retain their defaults:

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

Definitions follow the [TradingView built-in indicator reference](https://www.tradingview.com/support/folders/43000587405-built-in-indicators/).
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
The existing live CVD layer is not a substitute for full historical taker volume.

**Stage 2 catalogue.** The 62 additions below include names from both the Supercharts help index
and the [Advanced Charts library list](https://www.tradingview.com/charting-library-docs/latest/ui_elements/indicators/Indicators-List/).
The latter documents some names without a formula or defaults. The editor shows the actual Everytick
inputs; matching a library name is not a claim of pixel-for-pixel or seed-for-seed TradingView parity.

| Group | Additions |
|---|---|
| Moving averages and prices | ALMA, KAMA, LSMA (rolling regression endpoint), McGinley Dynamic, Hamming MA, Moving Average Channel, Guppy Multiple Moving Average, Median Price (HL2), Typical Price (HLC3), Average Price (OHLC4), Median (rolling median, EMA cloud and ATR bands) |
| Bands, stops and time | Envelope, Standard Error Bands, Chandelier Exit, Chande Kroll Stop, Volatility Stop, Bollinger Bars (equal-width bodies and wicks, not Bollinger Bands), 52 Week High/Low, Trading Sessions, TWAP, Visible Average Price |
| Oscillators | Accelerator, BBTrend, PPO, PMO, CMO, Connors RSI, Coppock Curve, DPO, Fisher Transform, KST, Pring's Special K, RCI, RCI Ribbon, Relative Vigor, SMI, SMI Ergodic, Trend Strength, Woodies CCI, Aroon Oscillator, Balance of Power, Bull Bear Power, Chop Zone, Linear Regression Slope, Majority Rule |
| Volatility | Mass Index, Standard Error, Chaikin Volatility, Choppiness Index, Ulcer Index, Average Daily Range, Relative Volatility Index |
| Volume | Chaikin Oscillator, PVT, Percentage Volume Oscillator, NVI, PVI, Ease of Movement, Elder's Force Index, Klinger, Relative Volume at Time, 24-hour Volume |

The Ergodic signal and oscillator are plots in one study; PPO/PVO are not a second copy of MACD.
Trend Strength correlates price with bar index, unlike the existing double-smoothed True Strength Index.
Linear Regression Curve uses LSMA; slope is price change **per bar**. Standard Error uses residuals of
a rolling least-squares fit (two fitted coefficients), not standard error of the mean. For the bands,
Everytick defaults to a 21-bar fit, 3-bar SMA smoothing and a multiplier of 2. Hamming uses symmetric
weights; the MA channel averages highs and lows separately. ADR averages chart-bar ranges: select daily
bars for a daily figure. Special K needs 725 bars before its main plot; the signal needs longer.

**Custom category.** Ten studies are listed under **Custom** in the category filter. They are
original implementations of widely published ideas, not copies of any third-party or paid script.
Each instance has its own inputs, plot colours and widths, and (for panes) reference levels.

| Study | Defaults and signal |
|---|---|
| Squeeze Momentum | BB 20 × 2 inside KC 20 × 1.5 ATR(SMA of true range) = squeeze; momentum is the 20-bar regression endpoint of price minus the mean of the Donchian midline and SMA; release marker on the first closed bar after a squeeze |
| WaveTrend | Channel 10, average 21, signal SMA 4; crosses marked on close, by default only beyond ±60 (or every cross) |
| RSI Trend Band | RSI 14 smoothed by EMA 5, SMA 20 ± 1 standard deviation; breaks are a close outside the band |
| ATR Trailing Signal | Wilder ATR 10 × 2 ratcheting trail; buy/sell when the close crosses it |
| Market Structure BOS/CHoCH | Pivots 5/5 confirmed by their right bars; a close (or wick) through the latest swing is a BOS in the current direction, a CHoCH against it |
| Liquidity Sweep | Wick beyond the latest confirmed swing (5/5, at most 200 bars old) with a close back inside |
| Fair Value Gap | Three-candle gap of at least 0.05% of price, formed on the third close, tracked for 200 bars until filled at the far edge or midpoint |
| Volume Breakout | First close beyond the prior 20-bar high/low; confirmed when base volume ≥ 1.5 × its prior 20-bar SMA, otherwise marked unconfirmed |
| Trend Consensus Score | Votes from close vs EMA 20, EMA 20 vs 50, MACD 12/26/9, RSI 14 vs 50 and +DI/−DI when ADX 14 ≥ 20; each vote ×20 (−100…+100), EMA 5 smoothed |
| Market Regime Filter | Background: high volatility when ATR 14 % of price ranks ≥ 80th percentile of the prior 100 bars; otherwise uptrend/downtrend when ADX 14 ≥ 25 and Choppiness 14 < 61.8, else range |

Signals are decided on a closed bar: the live bar never carries a marker, and swings appear only on the
bar that confirms them (never drawn back at the pivot). Sweeps and fair value gaps are OHLC price patterns;
they do not measure resting orders, liquidity or order flow.

**Settings and persistence.** Existing `et-chart-studies` keys such as `ema` and `ema:50` load unchanged.
New or edited instances append `@` and a validated configuration with a stable ID. A legacy source
gets an ID when first referenced. Source links refer to that ID and a plot number, not the current
order in the menu. A hidden plot can still feed a calculation. Cycles, dangling references and invalid
settings are errors; a parent cannot be removed until its consumers change source or are removed.
Invalid saved settings are not automatically overwritten. Favourites are stored separately in the browser.
Traditional, Classic, Fibonacci, Woodie, DM and Camarilla pivots use chart aggregates, never a
settlement feed. Manual VWAP takes the opening timestamp of a loaded bar (UTC Unix seconds; 0 = auto).

**Timeframes and alerts.** Chart-timeframe studies update on the live partial candle. For causal plots,
the timeframe selector also offers whole multiples up to one week: aggregation uses first open, extremes,
last close and separate volume sums. Boundaries are UTC (weeks start Monday). A higher bar is published
on its last constituent bar only after a subsequent chart bar proves it closed; before then the last
confirmed value remains visible. A gap breaks the aggregation and its warm-up. Finer, non-divisible
and unaligned data are not synthesized. A dependent study runs on the chart timeline and can consume
a confirmed higher-timeframe plot. Displaced, viewport-based and backpainted studies are not offered
as dependencies or alert sources. On-chart alerts detect a selected plot crossing a fixed threshold
at a **live** bar close: active, visible chart only; no background service, push delivery, replay of
missed alerts or historical/backfill notifications.

Separately, **On the server** in the Alerts block and **Alert** on supported perp drawings save
rules for background monitoring and linked Telegram delivery. The Frankfurt primary worker checks
them every 15 seconds; its web and worker processes share a persistent, host-local SQLite file outside
the release directory. Tokyo standby does not run this watcher. Cross-region replication of alert rules
and firing history is not guaranteed, and Telegram alert monitoring is unavailable during Tokyo failover.

Drawing alerts show a clock on their visible geometry (on, paused, fired or ended); an orange dot
means the stored line differs from the drawing and needs **Move to line**. Rectangles support
**enters or leaves**: a price is inside when it is between the two prices, including the boundaries,
and its time is between the two corners. The time edge alone never fires; the alert ends after
the right time edge (after the final bar can close for close checks). Closed-bar checks compare
two closes; live checks compare sampled prices, so an entry and exit between samples can be missed.
Moving or resizing a rectangle updates its server snapshot and re-arms it; a failed update is
shown and can be retried with **Update rectangle**. Paused and already-fired one-shot alerts stay
paused or fired when moved. These entry/exit operators follow the
[TradingView drawing-alert model](https://www.tradingview.com/support/solutions/43000763315/);
the finite time bounds above are everytick's explicit rectangle semantics.

**Coverage limits.** TWAP and relative volume use UTC anchors; relative volume matches offsets in
prior anchor periods, with no extrapolation of an unfinished bar. Session shading uses configurable
local clocks with IANA daylight-saving rules, not an exchange holiday calendar; a session range can
grow until the session ends. Visible Average Price recalculates on pan and zoom. The 52-week range
requires 364 days of uninterrupted chart coverage (use daily/weekly bars for 24/7 instruments);
24-hour chart-currency volume requires 24 hours of minute or finer bars, with no FX conversion.
Missing history produces a notice or warm-up gaps, not a partial range labelled as a full one.
Actual uptick/downtick Net Volume, volume-at-price profiles, historical delta/CVD, settlement/holiday
feeds, cross-symbol ratios/breadth, funding, OI, liquidation history, fundamentals and on-chain series
need data not present in the chart. Auto-drawing/pattern scanners, composite trading strategies,
exchange session annotations and projected Zig Zag legs are not part of this indicator/settings pass
(the Custom studies mark single-bar patterns only; they draw no trendlines or trade plans).

For a local production build, `node --experimental-strip-types scripts/check-chart-studies.mjs
http://127.0.0.1:PORT OUTPUT_DIR` exercises the real `/os` menu and worker with deterministic
candles at desktop and phone sizes. It does not access the invite-gated production site.

On a fullscreen `/os` chart, click or tap the ticker at the top left to switch markets without exiting.
Search, filter by category, or pick a favourite. A linked chart changes the board's market; a chart set to
**Its own** changes only itself. The local browser check is `node --experimental-strip-types scripts/check-fullscreen-market.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

Drag the selected drawing toolbar by its dotted grip or drawing name to uncover the chart or compare chips
(mouse or touch). Focus the grip and use arrow keys for keyboard movement, or Shift+arrow for larger steps.
Its position is kept for the mounted chart, including reselection and fullscreen re-entry, and stays within
the chart area on resize or rotation. Outside fullscreen the toolbar keeps its original fixed position.
The local browser check is `node --experimental-strip-types scripts/check-drawing-toolbar.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

Drag a parallel channel's lines or a rectangle's border to move it, or drag an anchor to edit it.
Dragging inside their filled areas moves the chart instead.

The **Measure** tool (`Alt+M`) draws a date and price range: the range filled in blue, arrows through its middle
toward the second point, and a label above a rise or below a fall reading the change, its percent and its count of
price steps (the shown decimals), over the number of bars (`봉` in a Korean browser). Pick it by its edges, arrows or
label. The local browser check is `node --experimental-strip-types scripts/check-measure-drawing.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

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

Retracement, extension and channel levels each have their own colour (grey 0 and 1, red .236, orange .382, green .5,
teal .618, cyan .786; blue, red, purple and pink past 1). A swatch on the selected drawing's toolbar puts every level in
that one colour; the round "Level colors" chip before the swatches brings the level colours back. The local browser
check is `node --experimental-strip-types scripts/check-fib-colors.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

A selected drawing's toolbar sets its line width (Auto or 1-6 px; text has none). Each indicator under Indicators ›
On chart has a width beside it for all its lines (Auto or 1-6 px; per-plot widths stay in its Settings). The local
browser check is `node --experimental-strip-types scripts/check-line-width.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

**Phone first screen** (`features/os/PhoneHome.tsx`): at 720 px and under, `/os` opens on a watchlist instead of
the chart: the starred markets with price and the day's move (also Most traded, Gainers, Losers; Edit and ＋), an
Explore page (category cards with the day's line, today's movers, news), the trading board's market above a tab bar
(Watchlist, Explore, Trade, Menu). A row opens its market on the trading board; ‹ or Back returns. An address naming
a market or board opens on the board; Menu → "Opens on" can make the board the first screen. Check:
`node --experimental-strip-types scripts/check-phone-home.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

**Exit ideas** (order ticket, with Take profit / Stop loss on): stop and take-profit ideas from the market's chart
on 15m, 1H or 4H, and the reward to risk of the ticket's prices. Stops: just past the recent swing (lowest low or
highest high of the last 20 closed bars, a quarter ATR beyond it) and 1.5 ATR from the entry; targets: 1.5R, 2R, 3R
of the stop's distance and the swing on the other side (last 50 closed bars) with its R. The buttons use plain names
("Below recent low", "Volatility stop", "2× your risk", "Recent high · 3.7×"; the method is in each button's tooltip),
sit in a two-column grid (one column in a narrow ticket), and the idea that is in the ticket is marked. A tap puts the
price into the SL or TP field. The summary shows risk and reward (dollars for the size, else the price move) with
"1 : R" and a red/green bar in that proportion, "Breaks even if N% of trades like this win" (1 / (1 + R), fees not
counted) and the share of the funds at risk (caution colour above 5%); with no stop it asks for one, and a stop past
the liquidation price is flagged. Logic
in `features/perps/model/exitsuggest.ts`, view in `features/perps/ExitIdeas.tsx`; the local browser check is
`node --experimental-strip-types scripts/check-exit-ideas.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

**Indicator legend**: under the prices, one row per indicator on the price chart, its name and inputs (`SMA 50 close`)
and each plot's value on the candle under the crosshair (the newest otherwise) in that plot's colour; an indicator in
its own pane shows its values beside the pane's name. Hovering a row (tapping it on a phone) shows hide/show, settings
and remove; a hidden indicator stays listed, greyed, with its eye; the chevron folds the legend (remembered). The
local browser check is `node --experimental-strip-types scripts/check-study-legend.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

**Script editor** (the chart's `Script` / `{ }` button, or Indicators › Write your own): your own indicator in a
subset of Pine Script v5/v6, kept in this browser and saved as you type. `indicator()`, inputs (`input.int`, `float`,
`bool`, `string`, `source`), variables, `var`, `x[n]`, `if`/`for`/`while`/`switch`, your own functions and tuples;
`ta.*` (sma, ema, rma, wma, vwma, hma, rsi, macd, bb, kc, atr, stoch, cci, mfi, dmi, supertrend, sar, highest, lowest,
crossover, pivothigh, valuewhen, barssince…), `math.*`, `color.*`, `str.tostring`; drawn with `plot`, `plotshape`,
`plotchar`, `hline`, `fill` and `bgcolor`. Labels, lines, boxes, tables and alerts are skipped with a notice;
strategies, `request.security` and arrays are refused with a reason. Add to chart puts it on as an indicator whose key
carries its own source (`script@{uid, script, ref}`), so it has settings (its inputs), widths and alerts like any
other, and stays on the chart if the saved script is deleted. It runs as closures in the indicator worker (never
`eval`), bar by bar, limited to 10 million loop turns and 2 s; an error stays inside the script and names its line.
The local browser check is `node --experimental-strip-types scripts/check-script-editor.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

The chart legend reads the candle under the crosshair (the newest one otherwise) as `O H L C`, then its change from the
close before it: `+0.35%` in the up colour, `-0.12%` in the down colour. The local browser check is
`node --experimental-strip-types scripts/check-legend-change.mjs http://127.0.0.1:PORT OUTPUT_DIR`.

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

### Alpha gate during judging

For the December 15 demo judging period, the invite-code gate is **off by default**, including when
`ALPHA_SECRET` is present. `/os` does not redirect visitors to `/alpha`, and server routes do not require an
alpha pass. This only removes the invite restriction: wallet/session signatures, non-custodial transactions,
rate limits and other server authentication remain unchanged.

- **Open access:** set `ALPHA_GATE=0` (or leave it unset). Only `ALPHA_GATE=1` enables the gate.
- **Restore the gate after judging:** set `ALPHA_GATE=1`; retain a server-only `ALPHA_SECRET` of at least 32 characters.
  Without a usable secret, an enabled gate refuses trading with HTTP 503.

This is a server-runtime flag, not a `NEXT_PUBLIC_*` setting. Update `/etc/everytick/terminal.env` on **each
serving origin**, including standby, and restart the web service to apply it. Do not remove or rotate
`ALPHA_SECRET` to open access: it also backs existing passes and other authentication. There is no automatic
end date; restore the gate explicitly when judging ends. These instructions do not deploy or restart anything.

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
