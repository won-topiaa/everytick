# Chart interaction handoff

- Branch: `won-topiaa-chart-double-tap-pane-scroll-jolt`. Before this task live (Frankfurt + Tokyo) was `83ddbb4`,
  release 20261127144804. Current branch tip: run `git rev-parse HEAD`.
- Current task (base `83ddbb4`): the owner asked for a gentler price-axis (right axis) drag again: the same drag
  distance must change the price range less. No amount was given; it was measured before and after (below).
- Status: implemented (`b29612c`) and verified locally. Deployment requested by the owner on 28 Nov 2026: internal
  main had moved to `1efbfc8` (everytick-ops: CEX/predict/stocks server and order-execution changes, no chart or
  deploy files), already live in both regions as release 20261127160800 (installed outside `et-git.sh deploy`, so
  S3 `HEAD.json` still named 20261127144804 until the next canonical push republished it). It was merged into this
  branch (not rebased; 1,195 tests, tsc and build pass after the merge), then this branch tip was pushed to canonical
  and deployed with the guarded wrapper to Frankfurt + Tokyo, from 1efbfc8 / 20261127160800. Check the live commit
  with `bash deploy/et-git.sh status`.
- Earlier tasks on this branch (trade markers outside candle wicks `1a824eb`, channel/rectangle fill drag `869b49e`)
  are complete and live; their notes and checks are in this file at `83ddbb4`.

## Price-axis drag (`lib/chart/engine.js` `priceAxisScale`)

- History: `exp(dy/150)` -> `/250` -> `/500` -> Lightweight Charts' rule (`c8a23fb`/`bc41e95`), each still "too
  sensitive". Measured cause: the Lightweight Charts rule scales inversely with pane height, and Everytick's panes are
  short (first Trade board chart at 1280x900 = 472 px price pane), so it was about twice as touchy as the `/500` era.
- Now: the same Lightweight Charts shape (range factor `(start + k) / (now + k)`, a press lower on the axis still
  scales faster), but the pointer moves `now` through a gear: `now = start - gear * dy`,
  `gear = H / max(2H, 1200)`. A pane acts like a Lightweight Charts pane twice as tall and at least 1200 px tall, so
  a short panel is no touchier than fullscreen. Constants `PRICE_AXIS_GEAR = .5`, `PRICE_AXIS_PANE = 1200`; to tune,
  change these and the recorded table in `lib/chart/price-axis-scale.test.ts`.
- Unchanged: centre-anchored scaling, return to the original range when the drag returns to the press, double-click /
  double-tap auto-fit, price-axis wheel (10% a step), time-axis drag (`exp(dx/200)`), chart wheel/trackpad zoom,
  pinch, chart pan (only `priceAxisScale` changed).

Measured in the app (`scripts/check-price-axis-drag.mjs`, real mouse on desktop, CDP touch on mobile), range change
before -> after for a press at half (`.5`) or three quarters (`.75`) down the price pane:

| layout / stage | pane px | .5, 40 down | .5, 40 up | .75, 100 down | .75, 100 up | log change cut (12 drags) |
|---|---|---|---|---|---|---|
| 1280x900 small panel (8x14) | 370 | +18.3% -> +5.0% | -13.4% -> -4.5% | +125.3% -> +22.8% | -37.6% -> -15.6% | 64-75% |
| 1280x900 Trade board chart (13x17) | 472 | +13.8% -> +5.0% | -10.8% -> -4.5% | +89.1% -> +22.8% | -32.0% -> -15.6% | 56-68% |
| 1280x900 large panel (24x32) | 899 | +6.8% -> +3.3% | -6.0% -> -3.1% | +32.9% -> +14.1% | -19.8% -> -11.0% | 47-54% |
| 1280x900 fullscreen | 832 | +7.4% -> +3.6% | -6.4% -> -3.3% | +36.5% -> +15.4% | -21.1% -> -11.8% | 47-54% |
| 390x844 phone panel | 658 | +9.5% -> +4.5% | -8.0% -> -4.2% | +51.0% -> +20.3% | -25.3% -> -14.5% | 46-55% |
| 390x844 phone fullscreen | 776 | +8.0% -> +3.8% | -6.9% -> -3.6% | +40.2% -> +16.7% | -22.3% -> -12.5% | 47-54% |

Restored (after fullscreen) measured identical to the panel in every layout. Price-axis wheel 1.1 and time-axis
drag 1.34986 identical before and after. No page errors.

## Verification

- `npm test` 1,193 pass (was 1,189; 4 new price-axis tests), `npx tsc --noEmit` clean, `npm run build` OK (the
  existing `features/workspace/drawer` "Attempted import error" warnings are unrelated and pre-existing).
- Browser: production build served with the command below, then
  `CDP_URL=http://127.0.0.1:PORT node --experimental-strip-types scripts/check-price-axis-drag.mjs http://127.0.0.1:3100 OUT`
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
