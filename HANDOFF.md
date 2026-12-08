# Chart interaction handoff

## Stock charts open on Price (owner, 3 Dec 2026: "주식은 기본 price로"; pushed, NOT deployed)

Merged canonical `d65b260` (clean) and added `chartScale(asset)` in `features/trench/model/trench.ts`: a stock's
`TokenChart` opens on Price, memes and Pre-IPO keep MCap; `TokenChart` takes `scale` (default "mcap", the other
callers unchanged) and `TrenchTradeView` keys it by mint so the default applies when one trade view switches token.
Checked locally (next start 3100 + preview-proxy 3200): NVDAx opens on Price ($149), meme on MCap, meme → TSLAx
on Price, TSLAx → OPENAI on MCap. Gate: 1,355 tests, tsc, build. Seen, not ours (rechecked in code): `TrenchTradeView` is
not keyed by asset (TrenchTerminal ~1147), so switching token from inside it (Picks strip, search: `openAsset`) keeps
its state: the amount/unit set once from `assetClass` (meme 0.1 SOL, stock $50) stays, and `useTokenTape`'s
`setPrints(cur => cur.length ? cur : …)` keeps the old token's trades and skips the new one's history. Unintended
(the per-class initial values show the intent); FIXED (owner asked): `key={selectedAsset.mint}` on
`TrenchTradeView`; checked locally: meme (5 trades, 0.1 SOL) → TSLAx shows TSLAx's 122 trades, $50, Price. The TP/SL preset is NOT a
carry-over: it is one global setting (`et-trench-tpsl-cfg-v1`, default 2x Moonbag) for every token by design; whether
stocks should start on "Stock Swing" is the colleague's call.

## Payment methods vs our plan (checked 3 Dec 2026, colleague's `b0475e3` Deposit Hub)

Plan A (all users): 1 card/Apple Pay/bank = Privy `fundWallet` when the wallet has it, else a MoonPay link (copy says
"Stripe / MoonPay", no Stripe in code); 2 other chains = deBridge and Relay links + Solana QR; 3 one "$" = USDC+USDG
merged in AccountSheet, perps Ticket converts only the shortfall USDG→USDC→Phoenix in one tx, spot/predict/Trench via
`ensureUnifiedUsdc` (separate swap tx); 4 region / sanctioned-wallet screening: NOT built (no code). Plan B: 5 the
"Hold idle $ as USDG" switch is off by default, but turning it on only shows a "Park … now" button (no automatic
parking after deposits or closes as planned); built before Paxos answered, which the plan made the gate; 6 Paxos
partner deal unknown: without it parking earns Everytick nothing and costs the user a swap.

## /os is now the "Trench" terminal (colleague everytick-release, canonical `1ec8a41`, live 20261203095533, checked 10:15 UTC 3 Dec 2026)

Seven commits on our `ab25866` (kept: `features/similarity`, ChartPane, failover.ts untouched): `0130937`/`673acef`
Node Data-Lake home (then reverted in `381702b`), `b0475e3` CEX Deposit Hub in AccountSheet (card/Apple Pay, bridge,
optional USDG 1-TX, `features/wallet/usdg.ts`), `a921a92`/`56e9bf3`/`1ec8a41` `features/trench` (memecoin Pulse
3 columns + Explore + Stocks & Pre-IPO + Monitor + Portfolio, Geist font, SSE `/api/tokens/pulse/stream`, Anti-Bot
shield). `app/os/page.tsx` renders `TrenchTerminal`, not `features/os/Os`: nothing in `app/` mounts the old terminal
now, and every old page redirects to `/os`, so the perps terminal (Phoenix ticket, Predict, Earn, board) is reachable
only through `/intent`. The token view (`TrenchTradeView`) uses `TokenChart`, so Fractal is there for tokens/stocks.
Seen on the live site, not fixed (not ours to change without the owner):
- Stocks: the 09:55 restart emptied prices again (`pricedAt` 0, 0 with liquidity at 10:17 UTC, see below). Trench
  counts a company as tradable when it has a price OR `dayReference` price OR liquidity OR volume, so it shows
  "587 tradable" / "Stocks & Pre-IPO 600" with Buy buttons while the catalog has no live prices; normally ~169 have
  liquidity. Ondo rows then show yesterday's reference price.
- Update 10:40 UTC: colleague deployed `d65b260` / 20261203103235 (Trench wallets/callouts/auto TP-SL; stock code
  untouched). After that restart Frankfurt had prices within ~1 min (169). Journals of `everytick` and
  `everytick-worker` on both servers since 09:50 UTC have no stock-catalog, `jup budget` or Jupiter 429 lines:
  `price()` swallows its failures, so the logs cannot say why it sometimes takes 1 min and sometimes 2 h.
  Write-up for the colleague: Claude Docs "Everytick 주식 가격이 재시작 뒤 비는 문제".
- `resolveUnifiedCollateral` (ticketsize.ts) now adds the wallet's USDG to USDC collateral 1:1.
- Mobile 390 px: the header's logo and tabs sit under the search box (Portfolio at x=436), footer links hidden: no
  way to switch tabs on a phone.
- A launchpad filter with no tokens (e.g. Bonk) shows "Streaming live Solana tokens…" instead of an empty state;
  `ACCEL 12.0x` (vol5m×12/vol1h) saturates on many cards; stock views default to MCap and show a "DEV %" row.
- `/api/tokens/icon/<mint>` 404 for new tokens (placeholders shown).

## Stock list empty for ~2 h after a restart (3 Dec 2026, seen, not fixed)

After the 06:22 UTC deploy restarted the worker, `/api/tokens/stocks` had no prices (`pricedAt` 0, error `jup budget`):
every company showed no liquidity, so the Stocks block and catalog listed 0 buyable shares until the 5-minute price
loop got Jupiter's 5 MB verified list at 08:29 UTC (169 again). Cause: keyless Jupiter (lite-api, `bg` budget 2 per
10 s in `features/spot/server/jupbudget.ts`; Jupiter's keyless limit is 0.5 req/s since its grace period ended
30 Jun 2026) and prices kept only in memory (`features/stocks/server/catalog.ts`, the disk file has rows, not prices).
Every restart risks this. Fix: `JUP_API_KEY` on the servers (owner's free key exists, "server-main", Jupiter org
"Main"; NOT on the servers; a free key is 1 req/s per org, shared by everything using it), and/or keep the last prices
on disk. Swap V2 / RFQ proposal for more stocks: Claude Docs "Everytick 주식 종목 확대: Jupiter Swap V2(RFQ) 연결 제안".

## Chart "Matches" searches deeper and is led by the shape (3 Dec 2026, LIVE 7635153 / release 20261203054143)

Deployed on the owner's request ("final code check, then deploy", 3 Dec 2026 ~05:46 UTC), both regions, clean
guarded deploy (scratch deploy25: per-region guard, since the regions differed). Before it: the colleague had pushed
canonical `a1bcc7b` (5 commits on 814b59b: /intent machine, unified wallet auto-pull, relay SOL rescue) and put it on
Frankfurt only (release 20261203033355; Tokyo stayed on 8621c03 / 20261203031238, and S3 HEAD.json still named
031238). Their commits share no file with ours; merged as `7635153` (merge, not rebase), gate 1,343 tests + tsc +
build here and on the canonical push. Both servers now run 7635153 (Tokyo brought up to the colleague's a1bcc7b too).
Live check: hourly BTC 6,000 bars from 2026-03-28, shape weight 0.8, floor 0.6, top shape 0.78; first search of a
market/frame 2-4.4 s from Korea, then 0.5-0.9 s. The failover finding below is still not fixed.

Owner, 3 Dec 2026: "Matches finds fractals, check it", then "do 1 and 2" (1: search more history, 2: let the shape
lead). Live 814b59b searched only the chart's first page (~2,000 bars: hourly BTC three months, 15-minute ETH five
weeks) and at the default 50/50 the indicator state outranked the shape (hourly BTC: shape 0.56-0.66, state
0.87-0.97).
- `features/similarity/history.ts` `deepen`: after the first page, the older pages the chart reads when scrolled back
  (`/api/live/candles?defer=1&before=`), from the oldest held, until 6,000 bars (search.ts keeps that many), the end
  of the history, a page still being fetched upstream (202 `pending`), an error, or 5 s. Perps markets only (stocks and
  spot tokens still search one page; the token route rate-limits by IP). Wired in `service.ts` `candles()`.
- Default weights 80% shape / 20% state (`model.ts` parseInput, `PatternPanel` slider). `search.ts` `SHAPE_FLOOR`
  0.6: while the shape weight is at least half, a window under it is not a match; none left → status
  `no_close_shape` (panel and `describeMatches` say so, Korean too); a state-led search is not held to it.
- Panel's coverage line now says how far back: "6,000 bars since 2024-03-08 · …".
- Checked against live data (read-only, from this Mac): hourly BTC 2,220 → 6,000 bars (from 2026-03-28), top shape
  0.64 → 0.78; 4h BTC from 2024-03; 15m ETH from 2026-10-01. First search of a market/frame 5-7 s from Korea
  (pages over the internet), then ~30 ms; on the server the pages are local. Local preview (build as
  `ET_ROLE=worker WEB_URL=https://everytick.xyz`, proxy for GET /api/*): panel opens on SOL 5m with 6,000 bars, 0.79 fit.
- Gate: 1,333 tests (+5: history.test.ts 3, search.test.ts 2), tsc, build pass.
- Not done: 6,000 is still the cap (5-minute bars: three weeks); the scores are still `1/(1+distance)` shown as
  "fit"; five matches are a small sample (no warning yet); no search across intervals (a 4h shape against past 1d).
- Weight remembered (owner, 3 Dec 2026: "remember the weight; leaving the site and coming back shows the default;
  default shape 80 / state 20"): `features/similarity/weight.ts` keeps the last slider value in the module only (no
  storage), so every chart's panel, a reopened panel and another market or interval open with it, and a reload or a
  new visit starts at `DEFAULT_SHAPE` 80 (also parseInput's default). Checked in the local preview: 80 → set 40 →
  close/reopen 40 → 15m 40 → reload 80 → set 60, leave for another site, Back: 80. (A page Chrome restores whole from
  its back-forward cache would keep its last value; this one was not.)
- Renamed "Fractal" (owner, 3 Dec 2026: "Matches → Fractal"; I had advised against it because the indicator list
  has "Williams Fractals", so the button's tooltip says "…(not the Williams Fractals indicator)"): the chart toolbar
  button, the panel title and a line under it ("Past charts shaped like the latest bars"), aria labels. LIVE ab25866 /
  release 20261203061817 on both servers (owner: "deploy", 3 Dec 2026 ~06:22 UTC; scratch deploy26). Tokyo's first
  install timed out at the switch handshake (the primary's SSM agent started the monitor's lock wait 4 min late, past
  the standby's 180 s window; Tokyo stayed on 7635153, healthy); retried Tokyo alone with the same guard and a fresh
  nonce (deploy26/standby26.sh + monitor26b.sh): switched and healthy. CloudFront invalidated by hand (the failed run
  stops before it). The research workspace's "Historical chart matches" task and the brief's wording are unchanged.
- FOUND, not fixed (pre-existing, `features/terminal/failover.ts`): an aborted POST counts as a dropped network.
  `attempt()` swallows every rejection, so when a panel aborts its own request (Matches does on every slider move,
  window change or close while a search runs) the wrapper retries, then trips the circuit: for 15 s every POST to
  /api/* (order builds included) goes to `/__b` (the standby origin). Seen in the preview (requests went to
  /__b/api/v1/similarity/search; the scratch proxy had no /__b and answered 404 until it was taught to strip it, as
  nginx does). Likely fix: in `attempt`, rethrow when `init.signal?.aborted`.

## The remodel was reverted (colleague, 2 Dec 2026 ~10:13 UTC, canonical `34d9611`, live release 20261202101323)

Canonical went back to our `77d3d68` (the original Phoenix perps terminal: ChartW board chart, compare, drawing
alerts, Layers, set leverage, the PnL row) plus the colleague's 12-file ticket / signing / access changes (`38c1401`).
Live (Frankfurt + Tokyo) is `814b59b`, release 20261202105716 (2 Dec 2026: the ports below; deploy24 scratch copy,
both servers switched, CloudFront invalidated, `/api/rates` live). Work now continues on branch `won-topiaa-chart-after-revert` (worktree `won-topiaa-after-revert`), made from
canonical; the old branch `won-topiaa-chart-double-tap-pane-scroll-jolt` (worktree `won-topiaa-cautious-guide`) keeps
the remodel-era work and is not merged (its board-chart fixes were for PrimeChart, which is gone). Ported here:
- Rates in compare on the original picker (`MarketPick`: a "Rates" group on a chart's ＋ and the rates after the
  markets under All; `compareUrl` reads `/api/rates/candles`): FRED daily + live 2Y/10Y/30Y from Hyperliquid (see
  "Live Treasury yields" below; files `features/charts/model/rates.ts`, `server/rates.ts`, `server/ratelive.ts`,
  `app/api/rates/*`).
- PnL row: the 00:00 UTC mark from hourly `/api/live/candles` and the dropped-request fix (the market history was
  off during the remodel, so 2 Dec has no 00:00 point there); Prime (atomic) positions left out of it.
- Board chart: drawings kept as `<market>` during the remodel joined once into `<market>:ws` (`adoptDrawings`);
  Layers → "My liq" now shows / hides one's own liquidation lines (`isMyLiqLine`: "my-liq", "my-v:…:liq"; on by
  default, localStorage `et-chart-my-liq`). Before, the chip only gated reading the cross-venue liquidation map
  (which only "Liq map" draws), so it did nothing visible.


## Remodel by everytick-release (canonical `497f80a`, live release 20261202052646, checked 2 Dec 2026)

Nine commits on top of our `77d3d68` (1–2 Dec UTC, 83 files), merged here as `57e42a2`; test 1342/1342, tsc, build
all pass. `npm ci` fails on canonical (package.json gained p0-ts-sdk, pump-sdk, pump-swap-sdk, spl-token, bn.js
but package-lock.json was not regenerated): install with `npm install --no-package-lock` locally.
- "Zero-Perp": the Perps desk is now "Trade" (`features/os/OrderBlock.tsx` → `features/prime/PrimeTicket.tsx`):
  1× spot (DFlow / Jupiter) and "Prime" margin up to ~4.4× with 0% funding (Kamino, Jupiter Lend, Save, 0.xyz).
  No Phoenix / GMX / Jupiter Perps ticket; the book, whales, funding, liq map, maker and options blocks are archived
  (`archivedBlock`), legacy perp scanners off unless `ET_ENABLE_LEGACY_PERPS=1`.
- Nav: Home · Trade · Predict · Lego (`features/lego/MoneyLegoStudio.tsx` + Earn) · Portfolio (+ Spend-to-Own block).
- Alpha email gate opened to the public (`AlphaPage` "Terminal is open").
- Earn: WSOL-debt LST Multiply vaults on Jupiter Lend (JupSOL / INF / JitoSOL / japanSOL / mSOL, up to ~13×) —
  part of the on-hold yield looping spec (below) is now there.
- Board chart = `features/prime/PrimeChart.tsx`: majors use our `ChartPane` (rail, patterns, drawings work), but
  (a) `symbol` is now `BTC`, not `BTC:ws`, so drawings saved on the old board chart (`et-draw:BTC:ws`) do not show;
  (b) no `alertSymbol`, so drawing / pattern alerts are not offered on the board chart; (c) `chips={[]}`: no
  Layers menu ("My position" is always on).
- Our work no longer shown: Portfolio "Today's PnL (UTC) / All-time PnL" row (`EtPnlRow` removed; model and
  `/api/portfolio/routed` still in the tree); the set-leverage figure (Trade's positions block is now
  `PrimePositionsBlock`; Phoenix positions are still listed and closable in Portfolio).
- Stale words: the Trade desk guide still says "whale markers and liquidation levels"; Portfolio's empty state has
  "Trade perps".

### Put back after the remodel (owner, 2 Dec 2026: "bring them all back"; live on Frankfurt c63c378 / 20261202072859)
- Board chart drawings: `features/prime/PrimeChart.tsx` `TickingPrimeChart` keeps them as `<market>:ws` again; the
  ones drawn since the remodel (`et-draw:<market>`) are joined once (`features/charts/model/drawmerge.ts`
  `adoptDrawings`, mark `et-draw-adopted:<market>:ws<<market>`; the plain key is left as it was). The plain key was
  also the old standalone terminal's (`features/terminal/Trade.tsx`, no longer routed), so its lines join too.
- Drawing / pattern alerts: `alertSymbol={tickingSymbol}`; the server watcher reads the same `/api/live/candles`.
  Only the Ticking (majors) path has them; spot tokens (TokenChart) and stocks never had drawing alerts.
- Portfolio "Today's PnL (UTC) / All-time PnL" row back under the equity figure (`EtPnlRow`). Prime positions
  (`v.atomic`) are left out (no entry price; their collateral would only dilute the return). The 00:00 UTC mark is
  now read from hourly `/api/live/candles` (`markAtFromBars`): `/api/live/history` has had no points since the
  remodel turned the market-history writer off. Also fixed a step-1 bug: the 00:00 marks request was dropped
  whenever the symbol list was recomputed and never asked again, so "today" left out the move since 00:00.
- "My liq" layer (owner, 2 Dec 2026: "turn My liq on and off from the Layers menu"): one's Prime liquidation
  lines (`prime-liq:<position>` from `useSpotBag`) on the board's Ticking chart, the spot fallback chart and the
  token board's chart (`TokenChart` prop `myLiq`). `features/prime/model/myliq.ts` + `useMyLiq` (localStorage
  `et-chart-my-liq`, on unless turned off, one choice for every chart). A chart wider than 860 px shows it as a
  toolbar chip, narrower inside Layers (the app-wide `.toolbar-chips` / `.toolbar-more` container rule).
  Checked (scratch `remodel/myliq.mjs`): chip off hides the liq line and keeps the entry line; after a reload at
  860 px the Layers menu shows it unchecked; on again brings the line back.
- Compare (owner, 2 Dec 2026: "put compare back", then "add interest rates"): the board's Ticking chart takes
  `compare` again (`PrimeChart` prop `compare` from `widgets.tsx`, kept in the block's `props.compare` as before;
  the ＋ sits before the price in the block head). The remodelled `MarketPick` lists Prime / stocks / spot, none of
  which the compare feed can draw, so in compare mode it lists the live-candle markets by class instead (All, Crypto,
  Stocks, Indices, Commodities, FX: 122 markets, e.g. MAG5, ET100, GOLD, WTIOIL, EURUSD) plus Rates; token search
  still adds a token. Rates: `features/charts/model/rates.ts` (DFF, SOFR, DTB3, DGS2, DGS10, DGS30; id
  `rate:<series>`), daily FRED figures (`features/charts/server/rates.ts`, 3 h memory cache, from 2010) served as
  candles by `/api/rates/candles?id=&before=` (400 a page, `more`) and listed with their latest by `/api/rates`;
  `useCompareBars.compareUrl` reads them. A rate is best drawn as "New pane" or "New price scale" (percent mode
  shows the yield's relative change). Checked (scratch `remodel/compare.mjs`): GOLD on the % scale, US 10Y in a pane
  at 4.93 (FRED 30 Nov), both kept across a reload.
- Live Treasury yields (owner, 2 Dec 2026: "isn't there a real-time one? find a free way", then "go"): Pyth has
  2Y-30Y yields but Hermes needs a paid key since 26 Aug 2026 (rates only on Pro, from $2,500/month) and they are
  not pushed on Solana; Hyperliquid's dex "para" lists `para:2Y`, `para:10Y`, `para:30Y` (price = yield %), free
  public API, checked against FRED from late Sep: 10Y +0.7 bp mean (2.9 max), 30Y +0.3 (8.3), 2Y +3.4 (7.7). So:
  FRED daily (now placed at 20:00 UTC, about when it is read) then, after its last figure, the market's trade
  candles at the chart's length (`liveCandle`) with the oracle price read every minute folded in (`liveBars`;
  `features/charts/server/ratelive.ts` reads only while charts ask, stops after 30 min idle, keeps 7 days in
  memory). `/api/rates` shows the live figure for the three yields. The 30Y trades a few thousand dollars a day:
  its trade candles stand still, the oracle readings move it. A third-party market: if it is delisted the rates fall
  back to FRED alone.
- Checked with fixtures (scratch `remodel/restore.mjs`, `remodel/pf2.mjs`): old + new line both listed, Alert
  posts `{symbol: BTC, interval: 3600, drawingId: old-line}`; today −$0.55 = Phoenix +1.98 − GMX 2.53 by hand.

- Deploy 2 Dec 2026 (owner: "deploy it all at once"): canonical had moved to 5bc0f93 (theme), merged as `c63c378`
  (test 1347, tsc, build), pushed to canonical, Frankfurt switched to release 20261202072859 (c63c378; tests 1347,
  439 assets, units active; public chunks carry the drawings merge, My liq and the PnL row). Tokyo standby did NOT
  switch and stays on 20261202070732 (5bc0f93): the monitor could not take Frankfurt's Git receive lock (the
  post-deploy bundle publish held it), so no approval went to the standby guard, which stopped as designed. Then the
  colleague pushed `29384ab` (/blocks page) on top of c63c378, so canonical is ahead of what is live; their next
  deploy carries our work to both servers. CloudFront was not invalidated (HTML is s-maxage=30; not needed).
  The colleague's releases have no `.git-commit` (a stale `.commit` = 987eddc and a `.source-sha256`): the deploy23
  scratch guard names such a live release `src:<.source-sha256>`; scratch `deploy23/monitor2.sh` waits for the
  primary locks (`flock -w 150`) and `standby-only.sh` re-runs only the standby, if ever needed.
- Branch: `won-topiaa-chart-double-tap-pane-scroll-jolt`. Before the remodel, live (Frankfurt + Tokyo) was `77d3d68`, release
  20261201151034 (2 Dec 2026 KST: positions show the leverage set, fixed; canonical had not moved; deploy22 scratch
  copy; live chunk 7883-e66e813045e56470.js). Before: `341d1c5`, release
  20261201145149 (1 Dec 2026 KST: pattern alerts / target ratios drop-down / axis tags / Fit targets, drawings list,
  pane resize, touch handles and loupe; canonical had not moved; deploy21 scratch copy; live chunks
  app/os/page-49cdc75eb9598ccd.js, 1125-859442fc7c4eb967.js). Before: `d9bf897`, release
  20261201120956 (Portfolio today (UTC) / all-time everytick PnL, step 1; canonical had not moved;
  deploy20 scratch copy; lazy chunk 2579.219c717a12deaff0.js carries the PnL row; /api/portfolio/routed answers).
  Before: `55fa9d5`, release 20261201025302 (locked drawings take colour/width; lock menu per drawing). Before: `edcb6b0`,
  release 20261201021744 (chart patterns in the rail with 1:0.5 / 1:1 targets, triangle by three corners). Before: `01d7a62`, release
  20261130152853 (RSI pane wheel zoom + parallel channel width handles). Before: `09386cc`, release 20261130145444 (RSI 30/70 dashed lines that can be seen). Before: `45570e7`, release
  20261130133600 (my position on the chart, merged with everytick-bot's `98736a5`). Before: `26df8a6`,
  release 20261130025818 (the open-account card + payer-key opening, merged with main `4b6e6a1`). Before: `9f485fc`, release
  20261129100101 (phone loading on top of canonical `7db8950`). Not live: `7e5ddd4` builder-paid registration. Before:
  everytick-ops' `c530385` carried our `a24e67f` (Phoenix activation diagnostics + raw trader-account check). Our deploy of `a24e67f` lost this Mac's network mid-run (07:50Z, about an hour): the Frankfurt
  install still finished (SSM c41e7892 Success); Tokyo got `a24e67f`'s successor through everytick-ops' own deploy.
- Positions show the leverage set, fixed (owner, 2 Dec 2026: "I opened at 10×, why 9.8×, and 7× before? show the
  leverage I set"). Live (77d3d68, 20261201151034). The moving figure was value ÷ (margin + profit); an isolated position also opens
  with 2% more margin than value ÷ leverage (relay: fees and spread), so it read 9.8× at once and fell as profit grew.
  Now `Pos.setLev` (model/account.ts): what the ticket recorded when the order went through
  (`features/perps/setleverage.ts`, localStorage `et-set-leverage-v1`, by wallet · market · side · cross/iso), or for an
  isolated position `isoSetLeverage` = round(entry value × 1.02 ÷ margin); a cross position nothing was recorded for
  keeps the moving figure. Applied in accountstore `useAccount` and the Portfolio overview; shown in the positions
  block (`leverageWords`, the moving figure in the hover text) and, through metaposition (`setLeverage`), the
  Portfolio's Perpetuals tab. The ROE TP/SL presets still use the moving figure (they are about the margin now).
  Checked with fixtures (scratch lev.mjs: SOL iso "10×" / now 9.8×, BTC cross recorded "5×" / now 3.4×).
- Chart patterns, round 2, and chart usability (owner, 1 Dec 2026: "do bundles 1 and 3"). Live (341d1c5, 20261201145149).
  - Pattern alerts: the Alert popup of a pattern has "Watch": its break (Neckline / Upper or Lower side / Breakout /
    Range top or bottom / Rim) or a target. Each is an ordinary drawing alert the server already watches: a horizontal
    price or a ray (from the earlier point through the later one, so it never "ends"), `drawingId` = pattern id +
    ":" + level key, condition cross_up / cross_down by the break's direction, a note "<pattern> · <level>".
    `lib/chart/patterns.js` `alertLevels` (from `readPattern(...).breaks` + targets).
  - Target ratios: a "Targets ▾" button on the toolbar drops down 1:0.5 / 1:1 / 1:1.618 / 1:2 to tick (owner: "not
    in a row, a list that opens below"; `drawing.ratios`, RATIO_CHOICES; closes on a click outside or another
    selection); "Fit targets" sets
    the price scale to the pattern and its targets (`engine.showPrices`). Targets in view are tagged on the price
    axis in the up / down colour (`PanedRenderer.targetTags`, spread apart from the last price's tag).
  - Drawings list (rail lock button, now "Drawings"): each row renames (click the name), hides (`drawing.hidden`:
    not drawn, not taken), locks, deletes (`engine.editDrawing` / `deleteDrawing`). name, hidden and ratios may change
    on a locked drawing (model.js STYLE_KEYS); `book.edit` normalises the patched drawing.
  - Indicator panes: drag the line above them to set their height (`paneLayout(h, n, subPx)`, kept in localStorage
    `et-chart-sub-px` for every chart; double click the line to reset). The engine keeps its scene while its key is
    unchanged, so ChartPane's `relayout` clears `sceneKey` before `invalidate()`.
  - Touch: handles hit within 18 px and drawn at 6 px on a coarse pointer (renderer `handleRadius` / `knobRadius`);
    a loupe (2x, 112 px) above the finger while the chart is drawing or a handle is dragged (`loupeOn` from ChartPane),
    painted right after each annotations / crosshair frame (painted on its own frame it lagged behind the finger).
  - Checked on screen with fixtures (scratch b1.mjs: ratios, fit, two alerts posted with notes, rename / hide /
    delete, pane 132 → 219 px; mob.mjs on a 390 px touch screen: loupe while placing, end handle taken 14 px off).
- Portfolio: everytick profit, step 1 of 3 (owner, 1 Dec 2026: "cumulative and today's return at a glance";
  "today as on Binance (00:00 UTC); only trades made through everytick count"; chose step by step). Live 1 Dec 2026 (d9bf897, release 20261201120956).
  Under Net Account Equity: "Today's PnL (UTC)" and "All-time PnL", each in dollars and as a return, with "since <date
  of the first everytick trade>". `features/portfolio/model/etpnl.ts` (pure, tested) + `useEverytickPnl.ts` (reads
  `/api/portfolio/routed` = the wallet's Phoenix transactions in `house_routed`, i.e. sent through our send path,
  then Phoenix's trades-, funding- and collateral-history from the browser, page by page back to the first one, and
  the 00:00 UTC marks from `/api/live/history`). Phoenix: realised less fees of everytick fills + funding since the
  first + open positions' unrealised in those markets; today: realised and funding since 00:00 + the positions'
  change since 00:00 (size and virtual quote at 00:00 from the first fill after it, or size × mark move). Venues
  (step 1): open GMX / Jupiter positions' unrealised, and its change since 00:00. Return: all-time over Phoenix's
  largest net deposit + the venue collateral; today over the worth at 00:00 + what was put in since.
  Next: step 2 swaps, step 3 closed GMX / Jupiter positions. Their everytick transactions are already on record:
  every swap and venue order carries our fee to the treasury, and the house page reads the treasury's history
  (features/house/model/house.ts readFee: wallet = signer, kind swap / perps-jupiter / perps-gmx). Closing proceeds on
  GMX / Jupiter come in a keeper's transaction, so step 3 pairs them by the position account.
  Checked on screen with fixtures (scratch pf.mjs: today −$0.55 −0.78%, all-time +$1.55 +2.28%, equal to the model).
- Locks (owner, 1 Dec 2026: colours would not change — the drawings were locked; "let me change colours even when
  locked, and pick which drawings to lock"). Live 1 Dec 2026 (55fa9d5, release 20261201025302). `DrawingBook.edit` (lib/chart/model.js) lets a style-only
  patch (color, width, oneColor) through on a locked drawing; points, text and delete stay locked. The rail's lock
  button now opens a menu: Lock all / Unlock all, then each drawing (colour dot, name — a pattern by what it reads
  as, "Trend line 2" for repeats — its first price, and a lock toggle); hovering a row selects that drawing on the
  chart (`engine.selectDrawing`), a click locks or unlocks just it (`engine.lockDrawing`). Test lib/chart/lock.test.ts;
  checked on screen (scratch lock.mjs: three drawings listed, one locked from the menu, its colour changed, a drag did
  not move it).
- Chart patterns in the left rail (owner, 1 Dec 2026: "put the chart patterns many people watch in the left bar:
  triangle, head and shoulders, double bottom ... and show each one's target price, e.g. a triangle's 1:1 and 1:0.5").
  Live 1 Dec 2026 (edcb6b0, release 20261201021744). A local preview of a build with live data: `next start -p 3100`
  plus a read-only proxy on 3200 sending only GET /api/* (not /api/points/*) to everytick.xyz (scratch preview-proxy.mjs). Drawn by hand, point by point, from the rail's new Patterns group (after Fibonacci): Head and shoulders
  (5 points; inverse read from the points), Double top / bottom (3), Triple top / bottom (5), Triangle / wedge (4;
  named Symmetrical / Ascending / Descending triangle, Rising / Falling wedge, Broadening or Range by its sides),
  Flag / pennant (3: pole start, pole end, breakout), Range breakout (2 corners), Cup and handle (4), AB=CD (3).
  `lib/chart/patterns.js` reads each (classic measured move: height where the pattern is widest, laid off from the
  break; triangles and ranges both ways, wedges against their slope); targets 1:0.5 and 1:1 (`TARGET_RATIOS`).
  `features/charts/patterndraw.js` draws and hit-tests them (PanedRenderer routes `pattern-*` there): lines, name,
  dotted height with its size, and each target as a short level in the up/down colour with "↑ 1:1  price  +x%"; a
  target outside the prices in view is pinned to the chart's top or bottom edge with a mark. The engine's placement
  now takes any number of points (`pointCount` from PATTERNS) and tells the hint which point is next ("Click the head
  (3 of 5)"). Drawing alerts do not cover patterns (the Alert button explains). Tests `lib/chart/patterns.test.ts`;
  checked on screen (scratch patterns.mjs: all eight drawn from the rail, names, hints, targets).
  The triangle is drawn by its three corners, in any order (owner, 1 Dec 2026, screen recording: drawn by four
  points, the shape jumped about — crossed lines, "Broadening formation", huge targets — while the last point was
  moved; the owner drew it by its corners, low, apex, high). `triangleKind`: the latest corner is the apex and the
  other two the base, unless the two later corners are within a sixth of the first gap in time (then it opens to the
  right: broadening). Height across the base; a triangle's or wedge's targets from the apex, a broadening one's from
  its wide end. The preview stays a triangle while the third corner travels (checked frame by frame, scratch tri3.mjs).
  Old four-point triangles in storage are dropped on load (DrawingBook skips invalid drawings).
  Targets pinned to the top edge sit 44 px down, below the selected drawing's toolbar.
- Parallel channel width (owner, 1 Dec 2026: "after drawing a parallel channel, let me widen or narrow it myself").
  Live 1 Dec 2026 KST (01d7a62, release 20261130152853; deploy17 scratch copy; live chunk 3432-d5700f6fec41dd30.js). A selected channel now has six handles like TradingView's: the base line's ends (points 0, 1, as
  before: the far side keeps its width), the far line's ends and middle (handle 2: the far line passes through the
  pointer; the third point's own dot is no longer drawn, it was a seventh dot somewhere on the far line), and the base
  line's middle (handle 3, `lib/chart/model.js` `movedChannelPoint`: the base moves across parallel to itself, the far
  side stays). The extra handles answer only while the channel is selected (`renderer.selectedId`, set in
  `annotations`); unselected, grabbing the far line still moves the whole channel. Undo works (one step per drag).
  Tests in `lib/chart/channel.test.ts`; checked on screen (scratch channel.mjs: width 293 → 402 → 315 → 249, undo).
- Indicator pane zoom (owner, 1 Dec 2026: "RSI too, zoom in and out by scrolling"; asked which, chose the vertical
  scale). Live with the channel handles (01d7a62, release 20261130152853). `panedrenderer.js`: a vertical wheel over an indicator pane (plot or its axis) scales that
  pane around the value under the pointer (`model/panezoom.ts`, same rate as the price axis, `priceWheelScale`; span
  kept between 1/40 and 10x the fitted span); a double click on a scaled pane fits it again (on a fitted pane the
  double click is the chart's own). Scaled panes write their range's ends on the axis. Kept: horizontal wheel pans,
  ctrl/pinch zooms time, the price plot's wheel zooms time. Changed: with more panes than fit, the wheel over a pane
  used to scroll the list; the list now scrolls by its thin bar at the right (or a compared market's pane). Before,
  the wheel over the RSI's axis scaled the price axis. Checked on screen (scratch probe2: RSI scaled, time and price
  axes untouched, axis wheel scales RSI, double click fits, price plot wheel still zooms time).
- RSI 30/70 (owner, 30 Nov 2026: "show 30 and 70 on RSI as dashed lines"). Live 30 Nov 2026 (09386cc, release
  20261130145444; deploy16 scratch copy; live chunk 3395-a35dae99d6df00c2.js carries it). The levels were already
  drawn, in the grid's colour (`#14161B` on night's black), so nobody saw them. `panedrenderer.js` `studyPane` now draws
  every study's levels (RSI 30/70, Stoch/MFI 20/80, MACD 0, CCI ±100 …) dashed `[4,4]` in `axisText` at 50% alpha;
  checked on screen in night and day.
- My position on the chart (owner, 30 Nov 2026: "like Binance, show my position and its return on the chart, on
  and off from the chart"). Live 30 Nov 2026 (45570e7, release 20261130133600; deploy15 scratch copy). The entry line reads "Long 0.003 · +$1.76 (+19.86%)" (size, profit, return
  on margin: `pnlPct`, as the Positions block counts it); a position the router placed on another venue now has its
  own lines too ("Short $178.29 · GMX-Solana · −$0.15 (−0.84%)", its liquidation estimate, and the TP/SL this page
  watches for it, drawn, not draggable). features/perps/model/positionline.ts (+test), features/perps/venuepositions.ts
  (one 15 s read of /api/worker/venues/positions per wallet for every chart, again 1.5 s after the trader acts),
  useMyLines. Switch: layer "mine" = "My position", first chip of the board's perps chart (Layers on a narrow chart),
  on unless turned off, kept in localStorage `et-chart-my-position`; it hides the position's lines, not orders. Other
  charts (tokens, stocks, lens, options, the old terminal) carry the layer key, off, with no chip.
  scripts/check-chart-position.mjs (fixtures: Phoenix long + GMX short, both labels, off/on, kept over a reload,
  Layers at 760 px) passed locally.
- 30 Nov 2026: `et-git.sh push` was run as if it pushed the work branch; it writes the canonical main (deploy
  source). 26df8a6 sat on canonical as PENDING_DEPLOY (live untouched, 4b6e6a1 both); the owner chose to deploy it
  then (guarded deploy, scratch copy deploy14): live 26df8a6 / release 20261130025818 on both regions, services and
  public pages fine, the card's chunk served live. Routine pushes: `git push origin <branch>` only.
- Merged main `4b6e6a1` (30 Nov 2026), which carries everytick-bot's `d2ff2f4`, live since release 20261129102158:
  the relay's sponsor opens the account and the wallet repays it in USDC inside its first deposit
  (`trySponsoredRegister`, relay/rentsponsor.mjs; only with enough USDC in the wallet, once a wallet, RENT_SPONSOR_DAILY
  20 a day). Order in `register` now: account there → the colleague's sponsor → our one-off payer key (when the page
  sends `payer`, i.e. every non-embedded wallet) → the wallet signs as before (embedded wallets only). Our
  off-by-default `registerSponsored` (REGISTER_SPONSOR_DAILY) is removed as superseded; `sponsoredRegisterSafe` stays
  (payerRegisterSafe uses it). submit-account uses their `submitRegister(authority, signed, payer || authority)`.
  Why both: on the owner's live try (30 Nov 2026, Phantom, Spot → Margin 20.09 USDC) the sponsor path did not apply
  and the old path failed again ("unexpected_register_trader_instruction … added Lighthouse ×5"); which sponsor
  condition failed is not logged for most of them (sponsor key, its balance ≥ 0.09 SOL, its USDC account, ledger).
- Opening the Phoenix account with the trader's own SOL (owner, 30 Nov 2026: "users paying it themselves is the norm;
  make it easy for first-time users"; scope chosen: the card and the opening both). Not deployed. Why a one-off key:
  Phantom adds Lighthouse instructions to whatever the wallet signs and Phoenix refuses such a registration. Checked
  against perp-api.phoenix.trade with throwaway keys: with `txFeePayer` = another key the wallet is not a signer (payer
  and Phoenix's onboarder are), and send-register-ixs took that shape (200k CU, any price) and stopped only at the
  unfunded payer's AccountNotFound. Flow: relay `register` with `payer` (`registerWithPayer`) answers "fund-payer"
  (an unsigned transfer wallet → payer key: rent + 5,000 × signers + 40,000 priority), "trim-payer" (more than
  400,000 extra: the key sends it back first) or the registration (payer key fee payer; priority price set so the key
  ends at exactly zero: an account left between zero and rent exemption fails the transaction). Rent from
  getMinimumBalanceForRentExemption(240 + 40 × maxPositions); 128 → 5,360 bytes → 27,879,040 lamports (many trader
  accounts on chain hold exactly that). Fees checked with getFeeForMessage (50,000 at 40,000 priority, exact).
  `payer-refund` sends whatever is on the key back. Browser: features/perps/openpayer.ts keeps the key in
  localStorage per wallet (before any SOL goes to it) until the account is open; collateral.ts `openWithPayer` (all
  non-embedded wallets, also at order time); embedded wallets keep the old path. Screen: features/os/OpenAccount.tsx,
  a card once a wallet with no account connects (desk: bottom right; phone: above the tabs): what it is, 0.028 SOL
  (+ dollars), Open account / Later (hidden for the visit); a wallet short of SOL with USDC converts first (one more
  approval); neither: "Add about 0.029 SOL". On an error with SOL left on the key: "Send back x SOL". Tests:
  relay/rules.test.mjs (payerPlan, openPrice exactness, traderBytes, payerRegisterSafe); scripts/check-open-account.mjs
  (fake wallet-standard wallet, fixtures: card, fund → payer-signed registration, wallet never signs it, done, Later,
  no SOL) passed locally; the relay ran locally against Phoenix + mainnet RPC for the low-SOL, fund, trim, refund and
  bad-key answers. Not tried with real SOL: the first real opening is the owner's, and the `[register]` log line
  says what Phoenix answered. Off switch: none needed for the old flow (embedded unchanged); to undo, revert this commit.
- Account-opening (Phoenix registration) decision handed to a colleague (owner, 29 Nov 2026: "users paying it
  themselves is the norm"). Write-up for them: Claude Doc "Phoenix 계정 개설비 대납 방안" (two options: selective vs
  everyone; open the account at wallet connect, not at the order). The builder-paid code (`7e5ddd4`,
  `registerSponsored`) stays in the relay but is OFF unless the host sets `REGISTER_SPONSOR_DAILY` (default 0), so a
  later deploy of this branch does not switch it on. `activationWhy()` (the reason in the ticket's silent path) stays on.
- Decision, 29 Nov 2026: the "Buy limit" line that appears with no price typed is the ticket's Limit tab filling the
  best bid (owner's 17 Nov request) and the chart drawing that draft; the owner chose to leave it as it is. (A mouse
  "+" at the price axis also makes one; not changed either.)
- Phone loading (owner, 29 Nov 2026, with two screenshots of TradingView's app opening: "load like this"): our mark
  (ui/Logo `Mark`) and our line ("Trade all of Solana.") bright over the watchlist's faint grey shape, the mark fading
  after 0.7 s, grey rows (`SkeletonRows`) until the prices are in. Before the app's code runs the server-drawn
  `PhoneSplash` (shown at 720 px and under only, `.ph-splash`) covers the old desk header that used to flash; it goes
  in the first layout effect. `scripts/check-phone-home.mjs` covers it (splash before the code at 390 px, none at
  1280 px; mark, grey rows, rows replacing them). Deployed alone on the owner's request (29 Nov 2026): branch
  `deploy-phone-loading` = canonical `7db8950` (everytick-ops/bot: synthetic indices, Explore's Indices shelf) + this
  commit = `9f485fc`, release 20261129100101 on both regions, CloudFront invalidated; `check-phone-home` passed
  against https://everytick.xyz twice (there the prices often arrive under the mark; the check accepts that).
- Phoenix activation, cause found (29 Nov 2026, the owner allowed reading only the relay's `[register]` lines in
  Frankfurt's journal): `refused AsZP…iwD9: unexpected_register_trader_instruction (HTTP 400); signed programs:
  Comput,Comput,L2TExM,L2TExM,L2TExM,L2TExM,EtrnLz,EtrnLz,L2TExM; trader account: none` — Phantom inserts five
  Lighthouse instructions into the wallet-paid registration (the cosign-slot placeholder no longer stops it).
  Owner's choice: the builder pays. `registerSponsored()` (relay): build-register-ixs with `txFeePayer` = the gas
  sponsor (Phoenix then makes the sponsor the rent payer and the wallet signs nothing), checked by
  `sponsoredRegisterSafe()` (tested), sponsor signs, send-register-ixs, wait for the account; caps: alpha pass +
  gateway limits, REGISTER_SPONSOR_DAILY (25), two a wallet a day, sponsor ≥ 0.05 + 0.028 + 0.002 SOL. Falls back to
  the wallet-paid flow, logging why ("no gas sponsor key on this host", "sponsor low", refusals). The ticket's silent
  path now shows the reason (`activationWhy()`). Not deployed: needs the owner's go. Whether the sponsor key is set
  on the hosts could not be checked (reading env files was refused); the `[register]` line after a retry will say.
- Merged everytick-ops `061536c` ("deterministic Phoenix activation": finalized blockhash for the register tx,
  processed-commitment checks, retries; it kept `phoenixRefusal`) as `88606df`; conflicts in orders.ts (kept the
  wallet-change line) and the relay's refusal branch (their special cases + our log). Added `sub0Raw()`: the main
  trader account read raw; `register` does not register again when an account is there that subsOnChain could not
  decode, and on Phoenix's `unexpected_register_trader_instruction` an account that is there lets the order go on.
  The log line now ends "signed programs: …; trader account: open | there, not readable | none". Gate locally 1,277
  tests + tsc + build; check-phone-home and check-exit-ideas pass. The owner uses Phantom (Lighthouse guard).
- Live (via c530385): the owner's retry showed "Phoenix said: unexpected_register_trader_instruction
  (HTTP 400)". Not our packing: a throwaway key's registration packed exactly as the relay does (compute budget ×2 +
  Phoenix's 2 instructions, legacy) passes Phoenix's instruction check and stops only at "AccountNotFound" (no SOL);
  the relay's account check address equals Phoenix's `traderPda`. Phoenix decides at send time whether
  `register_trader` belongs (`SendRegisterIxsResponse.includeRegisterTrader`), and its sibling error
  `unexpected_register_transaction_instruction` is a wallet guard's inserted instruction, so the leading cause is
  the wallet changing what it signs. Change: `walletChange()` (features/perps/model/walletchange.ts + test) adds
  "your wallet changed the transaction: added Lighthouse (wallet guard) ×2" (or what it was) to the reason when the
  signed message differs from the built one; the relay logs the signed transaction's programs. Next: deploy on
  request, the owner retries, and the reason says whether the wallet added something; ask which wallet they use.
- Tokyo rollback, 29 Nov 2026: 2.5 min after `a7129f8` went live (06:39Z), Tokyo's watchdog rolled Tokyo back to
  `0d253bc` / 20261129055201 (`/var/lib/everytick/changes.jsonl`: "rollback to 20261129055201"). Its ops engine
  had `maker` failing ("everytick-maker (:8793) does not answer"); the maker had already been restarted by the
  watchdog at 06:33Z, before that release, so the release was not the cause. Frankfurt kept `a7129f8`. The owner chose
  to deploy both: the deploy's guard and checks were run per region (each server against its own live commit; scratch
  copy `deploy11/guard-per-region.py`), watchdog untouched. The maker on the standby is everytick-ops' to look at.
- Last task, live (deployed on the owner's request, 29 Nov 2026): owner: "orders keep failing with Phoenix not confirming". The text is
  the relay's `submit-account` answer ("Phoenix did not confirm the registration"): the first order opens the Phoenix
  Margin account (`ensurePhoenixAccount`, features/perps/collateral.ts), the wallet signs, the relay hands it to
  Phoenix `/v1/exchange/send-register-ixs`, and Phoenix refused; its reason was neither logged nor shown, so every
  order stopped there the same way. Phoenix's `build-register-ixs` answers normally (checked with a throwaway key).
  Change: `phoenixRefusal(status, body, text)` (relay/server.mjs, tested in relay/rules.test.mjs) puts Phoenix's
  error and message, with the HTTP status, in the relay log (`[register] Phoenix send-register-ixs refused AbCd…WxYz:
  …`) and in the answer as `reason`; `signAndSend` carries it on the thrown error; the ticket's toast and the account
  sheet show "Phoenix said: …" under the plain sentence (`venueSaid`). Gate 1,274 tests + tsc, relay tests 23; both
  regions on `3f6480d` / 20261129072351. Next: the owner tries once and reads the reason.
- Before that, done and live (deployed on the owner's request after a local preview, 29 Nov 2026): the phone's first
  screen. Canonical gate 1,274 tests + tsc; guarded switch Frankfurt then Tokyo, CloudFront invalidated; both regions on
  `a7129f8` / 20261129063437, public 200; `check-phone-home` and `check-exit-ideas` passed against https://everytick.xyz,
  and a phone visit to the live site opens on the watchlist (4 rows, no page errors). Canonical had moved to `0d253bc`
  (everytick-ops: 1-click trading, wallet swap, main menu without Spot/Stocks/Earn, which open as boards from "New
  board"); built on `3b6dad8`, merged as `91e4aed` with no conflict. The phone's Menu lists the same `SITE_ORDER`, so it
  follows that cleanup. Gate locally 1,274 tests + tsc + build; `check-phone-home` and `check-exit-ideas` passed on it.
  Details of the phone's first screen (owner, 29 Nov 2026, with two screenshots of TradingView's app:
  "on a phone the site opens on a chart; make it like TradingView: clean, a watchlist of the markets I chose"). At
  720 px and under, `/os` opens on `features/os/PhoneHome.tsx` instead of the board:
  - Watchlist: the starred markets (`os-favorites`, the same list as the board's favourites row) with logo, name,
    price, the day's move and %; chips Most traded / Gainers / Losers; Edit removes, ＋ stars (MarketPick `adder`).
  - Explore: category chips (Crypto, Stocks, Commodities, FX, Pre-IPO), cards with the day's line
    (`/api/live/sparks`), Today's movers, News (`/api/worker/news/front` top stories, opened in a new tab).
  - Above the tab bar, the trading board's market, live, with its line; tabs Watchlist / Explore / Trade / Menu
    (Menu: the places, Docs, appearance, order sounds, "Opens on: Watchlist/Trade" kept as `os-phone-start`).
  - A row writes its market into the board before the board is drawn (`openFromHome`; a WsCommand to a board that
    is not mounted is dropped as "carried"), chart shown. On the board a phone shows ‹ in place of the E menu, and
    Back (lib/backlayer) returns to the page it came from. Search on the first screen opens what it finds the same way.
  - An address that names a board (`market`, `board`, `ws`, `add`, `token`) opens on the board (`opensOnBoard`).
  - Desktop unchanged. Pure parts in `features/os/model/phonehome.ts` (+ test). Styles `.ph-*` in `app/os.css`.
  - Check: `scripts/check-phone-home.mjs` (watchlist, lists, Edit, Explore, row to board, Back, ‹, Menu to
    Portfolio, `?market=` and "Opens on: Trade", desk unchanged). The other phone checks seed
    `os-phone-start=board` so they start on the board as before.
- Previous task, done and live (deployed on the owner's request after a local preview, 29 Nov 2026; canonical had not
  moved, gate 1,264 tests + tsc, guarded switch Frankfurt then Tokyo, CloudFront invalidated, both regions on
  `3b6dad8` / 20261129052426, public 200, `check-exit-ideas` passed against https://everytick.xyz at all three
  widths). Local preview with live data: `next start` on 3100 plus a small proxy (GET `/api/*` from
  everytick.xyz, writes refused, alpha door answered locally) on 3200. Exit ideas made friendlier (owner, 29 Nov 2026, with a screenshot of the live panel:
  "can it be a more user-friendly screen?"). Only `ExitIdeas.tsx`, `app/os.css` `.exit-*` and the model's new
  `Idea.kind` changed; `Ticket.tsx` untouched.
  - Plain names instead of ATR/R: stops "Below recent low" / "Above recent high" and "Volatility stop"; targets
    "1.5× / 2× / 3× your risk" and "Recent high" / "Recent low" with its multiple. The method is in each tooltip.
  - Header "Suggested exits", "From the 1H chart. Tap one to use it."; sections "Stop loss" / "Take profit", the
    latter saying which stop the risk is measured to.
  - Ideas in a grid, `repeat(auto-fill, minmax(min(100%, 140px), 1fr))`: two columns in a normal ticket or phone
    sheet, one in a narrow block. Each button: name, then price and % from the entry. The idea in the ticket is
    marked (`aria-pressed`, accent border).
  - Summary: "Risk $x   1 : R   Reward $y" (price moves when there is no size), a red/green bar in proportion,
    "Breaks even if N% of trades like this win", "N% of your funds at risk" (caution colour above 5%). With no stop:
    "Pick a stop loss to see what you risk and could make."
  - `scripts/check-exit-ideas.mjs`: narrow desktop block (1 column), wide desktop block (2), phone sheet (2); plain
    names, marking, "1 : 2", the bar, break-even 33%, no button overflow; pictures `*-picked.png`, `*-sized.png`.
- Before that, done and live (deployed on the owner's request, 29 Nov 2026): exit ideas below and price axis a third
  more sensitive (owner: "deploy, and raise the sensitivity a little"). Canonical gate 1,264 tests + tsc; guarded
  switch Frankfurt then Tokyo (fresh primary check delivered, locks released), CloudFront invalidated; both regions on
  `53cac8b` / 20261129025216, services active, public `/`, `/os`, `/api/health`, `/api/ping` 200;
  `check-exit-ideas` (desktop + phone) and `check-price-axis-drag` (12 stages, the new values) passed against
  https://everytick.xyz. Canonical had moved to `102b97b` (everytick-ops: off-chain intents, built on
  `59f695d`, so nothing of ours was dropped); merged as `972d151`, one conflict in `Ticket.tsx` (their imports and
  "TP fills as reduce-only limit" hint kept, `<ExitIdeas>` above it). Gate locally 1,264 tests + tsc + build;
  `check-exit-ideas` and `check-price-axis-drag` passed on that build.
- Exit ideas (base `1bd1328`): exit ideas in the order ticket (owner, 29 Nov 2026: "suggest a
  take-profit and a stop-loss when I go long or short, or work out the reward to risk"). Done, checked locally, pushed.
  - Model: `features/perps/model/exitsuggest.ts` (+ test).
  - View: `features/perps/ExitIdeas.tsx`, candles from `/api/live/candles`, kept 60 s.
  - `Ticket.tsx` touched in three places only: the import, the old one-line `tpsl-rr` R:R (now in the summary), and
    `<ExitIdeas>` under the TP/SL presets. It is the file other workstreams rework most.
  - Styles in `app/os.css` (`.exit-*`).
  - Check `scripts/check-exit-ideas.mjs`: desktop block and phone sheet; long and short; nearest stop and 2R into
    the fields; R:R 2, wins needed 33%, risk and reward with a size.
- 29 Nov 2026 KST, incident and restore: canonical `6c724a6` ("Everytick Engineering": soft TP/SL, ticketExec,
  account sheet, CSS class/emoji gates) was committed from a working copy taken at `80eda49` (its `.commit` file says
  `987eddc`). On top of its own changes it took out what had gone live after that, and it went live as
  20261128145919:
  - the script editor
  - the indicator legend
  - the ticket clearing after an order
  - the TP/SL fallback block

  Owner's choice: restore and deploy with the price axis. `59f695d` is an ours-merge of `6c724a6` with exactly
  `git diff 80eda49 6c724a6` applied on top (25 files, one conflict in `Ticket.tsx`). Outcome:
  - Their modular fallback and soft TP/SL replace the TP/SL fallback block (owner's choice).
  - The post-fill reset stays.
  - `.indicator-add.indicator-script` got a CSS rule for their new className gate.

  Gate 1,253 tests + tsc; guarded switch clean; `check-script-editor`, `check-study-legend` and
  `check-price-axis-drag` (12 stages) passed locally and against https://everytick.xyz.
  **Before pushing, other workstreams must start from the current canonical main, not from an older snapshot.**
- Indicator legend: deployed on the owner's request on 28 Nov 2026: gate 1,249 tests + tsc, guarded switch Frankfurt
  then Tokyo (fresh primary check delivered, locks released), CloudFront invalidated; both regions on `033bfa4`,
  services active, public 200, and `scripts/check-study-legend.mjs` passed against https://everytick.xyz.
- Script editor step 1 + order ticket (base `877baf4`): done and live. Deployed on the owner's request on 28 Nov 2026
  (owner chose to include the TP/SL fallback block). Canonical had moved 7 commits (everytick-ops: Phoenix routing,
  TP/SL lines for isolated positions…); merged as `3a09711` with one conflict in `Ticket.tsx`
  `tryResilientPerpFallback` (kept their market-or-limit condition and our `if (tpOn) return false;`). Gate 1,244
  tests + tsc; guarded switch Frankfurt then Tokyo, CloudFront invalidated; both regions on `3a09711`, services active,
  public 200, and `scripts/check-script-editor.mjs` passed against https://everytick.xyz (desktop and phone). The
  ticket changes were not tried with a real order (needs a wallet).
- Indicator legend (base `29b8215`, live since `033bfa4`) (owner, 28 Nov 2026, with a TradingView picture:
  "show the indicators in use, each moving average's value in its own colour"). Done, checked locally, pushed.
  `features/charts/model/studylegend.ts` (rows: name + inputs, values per plot at a bar, colours from customColor /
  per-bar colours / line / study), `boundedengine.js` `studyLegend`/`buildStudyRows` (DOM under the OHLC line, rebuilt
  only when the rows' shape changes, values updated per frame; buttons emit `study-legend` {action, index}),
  `panedrenderer.js` `paneLegend` (pane values on the crosshair layer beside the pane name, so pane scrolling and
  clipping need nothing new), ChartPane handles the buttons (`withStudyHidden`, `IndicatorMenu startEdit`, remove),
  fold state in `et-chart-legend`. Checks: `model/studylegend.test.ts`, the pane test in `interactions.test.ts`,
  `scripts/check-study-legend.mjs` (rows and colours vs the engine's values on the newest and a hovered bar, RSI beside
  its pane, eye, settings, remove, fold; 1280x900 and 390x844).
- Open question from the owner: why Phoenix orders fail often. Not measured: reading the Frankfurt journal was denied
  by the session's permission check, and the relay does not log `ok:false` reasons anyway (only thrown errors, as
  "order prepare failed"). Causes seen in code: isolated margin takes only USDC (relay "Isolated margin needs USDC
  collateral"), wallet-funded orders pack deposit, registration, subaccount transfer, order and TP/SL into one
  transaction (1232-byte limit), first orders open the Phoenix account ("Phoenix is busy opening accounts"),
  simulation rejections. Proposed: log failure reasons with counts, split deposit and order into two transactions,
  warn before an isolated order that needs more USDC than the wallet has.
- Line widths (base `c0c55a2`): done and live. Deployed on the owner's request on 28 Nov 2026: canonical `eecb0ec`
  merged as `5aa9b71`, gate 1,226 tests + tsc, guarded switch Frankfurt then Tokyo (fresh primary check delivered,
  locks released), CloudFront invalidated; both regions on `5aa9b71` / 20261128080723, the three services active,
  public `/`, `/os`, `/api/health`, `/api/ping` 200, and `scripts/check-line-width.mjs` passed against
  https://everytick.xyz (trend 4 px painted 4.0 px, EMA 3 px and back, desktop panel/fullscreen and phone).
- Script editor step 1 (base `877baf4`, live since `3a09711`) (owner, 28 Nov 2026: "like TradingView's
  Pine editor", step 1 = indicators; owner accepted: Pine v5/v6 subset, indicators only, kept in this browser, panel
  under the chart / full screen on a phone). Done, checked locally, pushed. Also, from the owner's questions about the
  order ticket: the ticket now clears after an order lands, and an order with TP/SL never falls back to a venue without
  TP/SL (see "Order ticket" below). Not live until the owner asks for a deployment.
- Fibonacci colours + legend change: deployed on the owner's request on 28 Nov 2026. Canonical had moved to `b619901`
  (everytick-ops), merged (not rebased) as `c0c55a2`; gate 1,221 tests + tsc; the guarded deploy switched Frankfurt
  to `c0c55a2` / 20261128072240, then everytick-ops pushed `eecb0ec` and deployed it at the same moment: the switch
  monitor could not take Frankfurt's locks ("Primary Git receive lock held"), Tokyo's install timed out waiting for the
  fresh primary check and stayed on `b619901` (as designed), and everytick-ops's own pipeline then brought both
  regions to `eecb0ec` / 20261128072836 (verified on both servers). `scripts/check-fib-colors.mjs` and
  `scripts/check-legend-change.mjs` passed against https://everytick.xyz. Lesson: read S3 `HEAD.json` and the locks
  right before starting; if everytick-ops is deploying, wait for it.
- Fetch canonical into `refs/remotes/canonical/main` (`git fetch BUNDLE refs/heads/main:refs/remotes/canonical/main`),
  not with `et-git.sh pull`: that fetches with `--prune` into `refs/remotes/origin/*`, which here is GitHub.
- Previous task (measure tool redraw, `f2e5874`): done and live. Deployed on the owner's request on 28 Nov 2026 from
  `cffd4be` / 20261127173854 (canonical was not ahead, so no merge): canonical gate 1,200 tests + tsc, guarded switch
  Frankfurt then Tokyo, CloudFront invalidated; afterwards both regions on `f2e5874`, the three services active, public
  `/`, `/os`, `/api/health`, `/api/ping` 200, and `scripts/check-measure-drawing.mjs` run against
  https://everytick.xyz read the same labels and pixels as locally.
- Earlier tasks on this branch (trade markers outside candle wicks `1a824eb`, channel/rectangle fill drag `869b49e`,
  price-axis drag gear `b29612c`) are complete and live; the first two's notes and checks are in this file at
  `83ddbb4`.

## On hold: LST/SOL yield looping (owner, 2 Dec 2026: checked against "solana_yield_looping_architecture_spec.md", then "hold")

- Already there (features/earn/server/flashmultiply.ts, jupmultiply.ts, savemultiply.ts, AtomicMultiplyPanel): the
  one-transaction loop (Kamino flash borrow → Jupiter swap → deposit / borrow on Kamino, Jupiter Lend or Save → flash
  repay, v0 + lookup tables), its one-transaction unwind, simulation before signing, our fee, Net Carry APY, max safe
  leverage and the liquidation price. LSTs (JitoSOL, JupSOL, mSOL, INF) are bought with USDC debt: directional.
- Missing for the spec: LST collateral with SOL debt (the carry trade), eMode (safe LTV is capped at 85% × 0.92,
  about 5×), the LST staking APY (Sanctum / Jito) in the net APY, the depeg liquidation buffer, break-even days,
  guardrails (red on negative carry, 5–8× default), a keeper (utilization alerts, auto-deleverage: needs a delegated
  authority design), a simulate endpoint.
- Suggested order when resumed: step 1 the SOL-debt loop with its figures; the keeper after.

## Planned, not built: orders from a drawn line (owner, 28 Nov 2026: plan A, "write it down, don't add it yet")

- Ask: when price touches a trend line the owner drew, open a long or short, with settings such as R:R and SL/TP.
- Decision: plan A. It runs in the browser while the chart tab is open, signs with the one-click session (Cross
  margin only, as the algos do), and keeps no key on the server. Plan B (the server trading 24/7) was not chosen
  because the server would have to hold a delegated trading key.
- Entry point: an "Order" button on the selected drawing's toolbar, next to `DrawingAlert` (ChartPane `sel-bar`), for
  trend, ray, extended and horizontal lines. An armed line is drawn dashed with an icon, and SL/TP preview lines are
  drawn from the settings.
- Runner: a pure decision module plus a runner, as `features/perps/model/algos.ts` + `algorun.ts`.
  - The line's price at a time comes from `features/alerts/chartrules.ts` `lineAt(drawingSource(d, log), t)`
    (log-aware, the same rule the server alerts use).
  - Triggers: touch / cross up / cross down via `crossed()`, or a bar *close* beyond the line on a chosen timeframe
    (filters wick fakeouts).
  - It fires once, then disarms.
- Execution: a Phoenix market order (later also a limit at the line). SL/TP go in the same transaction (relay
  `takeProfit`/`stopLoss`, as the ticket sends them), signed with `activeSession` (`features/perps/orders.ts`). It
  never falls back to another venue (same rule as `tryResilientPerpFallback`'s `tpOn` guard).
- Horizontal lines can instead be real resting Phoenix orders (limit/stop), which keep working with the tab closed.
- Tab closed: the existing server drawing alert (Telegram, `features/alerts/server/monitor.ts`) can say "line touched,
  no order sent".
- Storage: per symbol in this browser, keyed by drawing id; deleting the drawing removes its plan.
- Settings v1 (must have):
  - side
  - trigger (touch / cross up / cross down / close beyond + timeframe)
  - size ($, or risk % of the account: size = risk $ / |entry − SL|)
  - leverage
  - SL (price / % from entry / beyond the line by %)
  - TP (R:R multiple of the SL distance / price / %)
- Later (nice to have):
  - entry type (market with max slippage, or limit at the line)
  - validity (once / until a time)
  - existing position (skip / add / flip)
  - caps (max notional, fires per day, daily loss limit)
  - confirm before sending
  - notices (toast + Telegram)
- Limits to state in the UI:
  - the tab must stay open; phones pause background tabs
  - Cross only
  - Phoenix TP/SL always covers 100% of the position
  - fast moves slip past the line
- Tests when built:
  - decisions: crossings, close confirmation, risk sizing, SL/TP from R:R
  - the runner with a fake clock
  - a browser check with fixtures and a mocked `/api/tx`

## Script editor (`lib/chart/script/`, `features/charts/ScriptEditor.tsx`)

- Language: `lexer.js` (4-space blocks; brackets or an indent that is not a multiple of 4 continue a line),
  `parser.js` (Pine precedence, `if`/`switch` as values, functions, tuples), `compile.js` (name resolution, closures,
  per-call-site state, `x[n]` history kept only for variables read that way, inputs, outputs), `builtins.js` (`ta.*` per
  Pine's reference implementations, `math`, `color`, `str`; lookup tables have no prototype, so `constructor` or
  `toString` are unknown names). No eval or Function anywhere.
- Study: key `script@{"uid","script","ref"?,"params"?,"plots"?,"levels"?,"alert"?}` (`script/index.js`
  `scriptStudy`, wired in `indicators.js` `parseScript`/`encodeStudy`/`raw`). Inputs become the settings schema
  (int/float bounds, bool and string options, source). A key whose script no longer compiles still loads
  (`scriptError`), draws nothing and says why; validation skips its plots. Max key 192 KB, source 64 KB.
- Outputs → lines: plot styles line/steps/histogram/circles/crosses, `plotshape`/`plotchar` markers placed
  above/below/centred (in a pane, at the top or bottom of the script's own plots), `hline` dashed (grey by default),
  `fill` (`fills` with `ownAlpha`, now also painted in panes), `bgcolor` (per-bar colours, kept out of pane scaling).
  Renderer: per-bar colours on lines and markers, `circle` marker, `dash`.
- Editor: saved list `et-scripts` (50, newest first, saved 400 ms after typing and on Add); Add to chart / Update on
  chart (moves every study with this `ref`, keeping settings that still apply) after a trial run on the chart's
  candles; Delete is two-step; Tab/Shift+Tab indent, Enter keeps and opens indents, Ctrl/⌘+Enter applies; errors jump
  to their line. Indicators › On chart has Edit for a script; Settings hides Timeframe for scripts.
- Checks: `lib/chart/script/script.test.ts` (syntax, Pine semantics, 13 `ta.*` against the chart's own indicators,
  outputs, inputs, errors, limits, 6,000 bars < 400 ms), `script/render.test.ts`, the pane test in
  `features/charts/interactions.test.ts`, and `scripts/check-script-editor.mjs` (open, add, error on its line,
  update to an RSI pane, input in Settings, Edit from the list, Tab/Enter, reload; 1280x900 and 390x844).
- Next steps the owner was shown: 2 = alerts (`alertcondition`), `request.security`, drawing objects; 3 = strategies,
  libraries, sharing.

## Order ticket (`features/perps/Ticket.tsx`, owner's questions 28 Nov 2026)

- After an order lands (every route sets `phase` to "done": Phoenix, 0%-funding, Jupiter/GMX split, ladder) the
  size, size slider and TP/SL prices clear; side, type, leverage, margin mode and the TP/SL switch stay.
- `tryResilientPerpFallback` returns early when TP/SL is on: those venues take no TP/SL and cannot add them later, so
  an order with TP/SL now fails with Phoenix's error instead of opening without its exits.
- Facts for the owner (read from code, not changed): a Phoenix position's TP/SL can be added, changed or removed later
  in the Positions block (row ▾ → Exits: Set/Change/Remove exits → `bracket`), or moved/removed on the chart lines.
  Positions on the 0%-funding route, Jupiter or GMX have only Close; a market order without TP/SL may be routed there.
  Not browser-checked with a real order (needs a wallet).

## Line widths (`features/charts/ChartPane.tsx` selected-drawing toolbar, `IndicatorMenu.tsx`, `indicators.js`)

- Drawings: every drawing but text gets the width select the path already had (`Line width`, Auto / 1-6 px; path
  keeps its 2 px default and label `Path line width`). Auto = no `width` (1.2 px, 1.8 selected); a width is kept in
  the drawing (`model.js` already validated 1-6) and Auto removes it. The renderer already drew every type with
  `d.width`. The toolbar wraps (`.width-selection`, like `.path-selection`) so it fits a phone.
- Indicators: the per-plot width (Auto / 1-6) was already in each indicator's Settings. Now each row of Indicators ›
  On chart has a width select for all of that indicator's line plots (`withStudyLineWidth`; histograms, ranges and
  backgrounds take none, `sizedPlots`; "Mixed" when they differ). It keeps the instance's uid, inputs, colours,
  hidden plots, levels and alert; an untouched study keeps its plain key.
- Checks: `lib/chart/linewidth.test.ts` and `scripts/check-line-width.mjs` (a saved trend line set to 4 px from the
  toolbar paints 4.0 px and back to Auto; an EMA set to 3 px from the list is plotted 3 px and back to Auto; 1280x900
  panel and fullscreen, 390x844 touch).

## Fibonacci level colours (`lib/chart/renderer.js` `FIB_COLORS`, `drawing`)

- Before: every level in the drawing's colour (gold by default), 0.5 and 0.618 solid and the rest at 55 %; the owner's
  screenshot showed the zones hard to tell apart.
- Now: retracement, extension and channel levels (`FIB_LEVEL_TYPES`) in TradingView's colours, line and label, solid:
  0 and 1 `#787B86`, .236 `#F23645`, .382 `#FF9800`, .5 `#4CAF50`, .618 `#089981`, .786 `#00BCD4`, 1.618 `#2962FF`,
  2.618 `#F23645`, 3.618 `#9C27B0`, 4.236 `#E91E63`. Saved fibs (no new field) show them at once. The extension's dashed
  legs, the handles and time zones (bar counts, not price levels) keep the drawing's colour.
- One colour: a swatch on a selected retracement/extension/channel sets `{color, oneColor: true}` and the old look
  returns (that colour, 0.5/0.618 solid, rest 55 %); the "Level colors" chip (conic gradient built from `FIB_COLORS`,
  exported through `engine.js`; CSS may not hold hex values, `lib/designscale.test.ts`) clears `oneColor`.
  `model.js` keeps `oneColor` only when `true`, so it survives storage, copy and undo.
- Checks: `lib/chart/fibcolors.test.ts` and `scripts/check-fib-colors.mjs` (a gold fib saved under `et-draw:BTC:ws`,
  a drawn one by mouse at 1280x900 and touch at 390x844, panel and fullscreen: every level's pixel in its colour; a
  swatch then all one colour at 55 %/solid; one colour kept over a reload; the chip brings the colours back).

## Legend change (`features/charts/boundedengine.js` `updateLegend`, `model/closechange.ts`)

- After `C …` the legend shows the candle's change from the previous candle's close (binary search in
  `buffer.data`), two decimals, `+`/`-`, `0.00%` when it rounds to nothing (never `-0.00%`), nothing for the first
  candle loaded. `.chart-change.up/.down` use `var(--up)` / `var(--down)`.
- On a 390 px phone the legend already wrapped after `C` before this change; the change stays beside the close.
- Checks: `features/charts/model/closechange.test.ts`, the legend test in `features/charts/interactions.test.ts`, and
  `scripts/check-legend-change.mjs` (hovers fixture candles at 1280x900 until one rose and one fell, comparing text and
  colour with the fixture; at 390x844 the newest candle against the engine's own close before it).

## Measure tool (`lib/chart/renderer.js` `measure`, drawing and hit)

- Before: a line from the first point to the second with `+7.91% · 14400m` beside it, in the drawing colour (gold by
  default), so it read as a trend line.
- Now: the range between the two points filled at 20 %, a vertical arrow through its middle pointing at the second
  point's price and a horizontal one pointing at its time, and a solid label 10 px from the range, above a rise and
  below a fall (flipped, then clamped into the plot when it does not fit), centred and kept inside the plot. Label:
  `change (percent) steps` over `N 봉`, e.g. `13,907.01 (7.91%) 1,390,701` / `240 봉`; a fall reads
  `-13,907.01 (-7.33%) -1,390,701`. Steps are the change over `10^-dp` (ChartPane passes `priceTick`); a chart with
  its own format (TokenChart's market cap) has no steps. Bars are counted in chart slots (closures do not count).
  "봉" where the browser's first language is Korean, `bars`/`bar` otherwise (the chart's other words are English).
- New measures start in `#2962FF` (`MEASURE_COLOR`, the reference picture's blue, white text); other tools keep the
  drawing colour, and the selection bar can still recolour a measure (label text turns dark on light colours).
  Existing saved measures keep their colour and are now drawn the new way.
- Picking: edges, the two arrows, the label and the two handles; the rest of the fill pans, as a rectangle's does.
- Checks: `lib/chart/measure.test.ts` (label text, placement, painting, picking, colour) and
  `scripts/check-measure-drawing.mjs` (real app, ko-KR browser, mouse at 1280x900 and touch at 390x844, panel /
  fullscreen / restored: kept type and colour, label text, label blue above a rise and below a fall, fill alpha 0.2,
  arrow pixels, the arrow selects it, no page errors). Pictures from the last run: desktop and mobile panels read
  `224.14 (0.36%) 22,414` / `34 봉` and `-224.14 (-0.36%) -22,414` / `34 봉`.

## Price axis: drag and wheel (`lib/chart/engine.js` `priceAxisScale`, `priceWheelScale`)

- 29 Nov 2026, later (`1d560e5`): owner: "raise the sensitivity a little". Both gestures a third more sensitive:
  `PRICE_AXIS_GEAR = 1/3`, `PRICE_AXIS_PANE = 1800` (a pane acts three times as tall, at least 1,800 px; the 600 px
  bend stays), wheel e^(0.0004 per px) (a 100 px notch about 4%).
- Price axis (base `5098cb7`, live since `59f695d`): owner, 29 Nov 2026 KST: "scrolling the price axis: much less sensitive,
  it is still too high". Both gestures were lowered:
  - Drag gear halved: `PRICE_AXIS_GEAR = .25`, `PRICE_AXIS_PANE = 2400`. A pane now acts as a Lightweight Charts
    pane four times as tall, at least 2,400 px (was twice as tall, at least 1,200 px).
  - Wheel/trackpad: `priceWheelScale(deltaY, deltaMode, plotH)` = e^(0.0003 per px), at most 120 px a step; lines
    count 33 px, pages the pane. It was 10% per wheel event whatever its size, and a trackpad sends dozens of events
    a swipe (1.1^30 ≈ 17x). A purely sideways wheel (deltaY 0) no longer zooms.
- History of the drag: `exp(dy/150)` -> `/250` -> `/500` -> Lightweight Charts' rule (`c8a23fb`/`bc41e95`) -> gear
  0.5 / 1,200 px (`b29612c`, live 28 Nov) -> gear 0.25 / 2,400 px (`59f695d`) -> gear 1/3 / 1,800 px (`1d560e5`,
  "a little higher"). Each step before the last was still "too sensitive". The Lightweight Charts rule scales inversely with pane height, which is why the gear exists.
- Unchanged: centre-anchored scaling, return to the original range when the drag returns to the press, double-click /
  double-tap auto-fit, time-axis drag (`exp(dx/200)`, measured 1.34986), chart wheel/trackpad zoom, pinch, chart pan.

Measured in the app (`scripts/check-price-axis-drag.mjs`, real mouse on desktop, CDP touch on mobile), range change
gear 0.5 -> 0.25 -> 1/3 for a press at half (`.5`) or three quarters (`.75`) down the price pane:

| layout / stage | pane px | .5, 40 down | .5, 40 up | .75, 100 down | .75, 100 up |
|---|---|---|---|---|---|
| 1280x900 small panel (8x14) | 370 | +5.0% -> +2.4% -> +3.3% | -4.5% -> -2.3% -> -3.1% | +22.8% -> +10.2% -> +14.1% | -15.6% -> -8.5% -> -11.0% |
| 1280x900 Trade board chart (13x17) | 472 | +5.0% -> +2.4% -> +3.3% | -4.5% -> -2.3% -> -3.1% | +22.8% -> +10.2% -> +14.1% | -15.6% -> -8.5% -> -11.0% |
| 1280x900 large panel (24x32) | 899 | +3.3% -> +1.6% -> +2.2% | -3.1% -> -1.6% -> -2.1% | +14.1% -> +6.6% -> +9.0% | -11.0% -> -5.8% -> -7.6% |
| 1280x900 fullscreen | 832 | +3.6% -> +1.7% -> +2.3% | -3.3% -> -1.7% -> -2.2% | +15.4% -> +7.2% -> +9.8% | -11.8% -> -6.3% -> -8.2% |
| 390x844 phone panel | 658 | +4.5% -> +2.2% -> +3.0% | -4.2% -> -2.1% -> -2.8% | +20.3% -> +9.2% -> +12.7% | -14.5% -> -7.8% -> -10.1% |
| 390x844 phone fullscreen | 776 | +3.8% -> +1.9% -> +2.5% | -3.6% -> -1.8% -> -2.4% | +16.7% -> +7.7% -> +10.6% | -12.5% -> -6.7% -> -8.7% |

Wheel in headless Chrome at device scale 2: Playwright's 100 px notch arrives as 50 px, so +2.0% (was +1.5%, and +10%
before that). 30 steps of 10 px (a trackpad swipe) come to +6.2% (was +4.6%, and 17x before that). The check compares
each with the steps the page received. No page errors.

## Verification

- `npm test` 1,264 pass after merging `102b97b` (1,257 before it), `npx tsc --noEmit` clean, `npm run build` OK (the
  existing `features/workspace/drawer` "Attempted import error" warnings are unrelated and pre-existing).
- Browser: production build served with the command below, then
  `CDP_URL=http://127.0.0.1:PORT node --experimental-strip-types scripts/check-measure-drawing.mjs http://127.0.0.1:3100 OUT`
  (and `scripts/check-price-axis-drag.mjs`, `check-fib-colors.mjs`, `check-legend-change.mjs`, `check-line-width.mjs`, `check-script-editor.mjs`, `check-study-legend.mjs` the same way)
  (without `CDP_URL` it launches Playwright's own Chromium). Fixtures never contact trading services; `/api/*`
  (including `/api/points/alpha/me`) is answered locally, so the alpha gate does not redirect.

```sh
ET_ROLE=web ET_STANDBY=1 POINTS_SYNC_MIN=0 DATA_DIR=/tmp/everytick-chart-preview \
  npx next start -p 3100 --hostname 127.0.0.1
```

`next dev` fails on the Yellowstone native import; use the production build.

## Deployment (only on explicit owner request)

Internal canonical push through `et-git.sh` (pre-receive runs test + tsc), then the guarded wrapper (per-region flock,
canonical/live checks, re-check right before the switch). If canonical is ahead, merge it (do not rebase) to keep live
commits. Afterwards check both regions' `current/.git-commit`, the three services active, and public `/`, `/os`,
`/api/health`, `/api/ping` 200. Known unrelated alerts: Tokyo standby `everytick-maker` restarts; occasional Phoenix
API 429 in health.

Do not push GitHub `main`, force-push, create a PR, change watchdog/AUTO_ROLLBACK, or deploy unless explicitly requested.
