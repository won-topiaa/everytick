# Chart interaction handoff

- Branch: `won-topiaa-chart-double-tap-pane-scroll-jolt`; base: `1ca2229`.
- Implementation commit: `869b49e0cc1cd3ea64b8742fffd66b6c2ea59213`.
- Current branch tip: run `git rev-parse HEAD` (handoff-only commits may follow the implementation).
- Status: channel/rectangle fill-drag fix is complete and deployed as `e0d558a`.
- Current task (base `e0d558a`): place sell trade markers above candle highs and buy markers below
  candle lows, with sell labels above their circles and buy labels below. Keep amount-based sizing,
  same-side aggregation, opposite-side separation, compact-chart scaling, accessible details,
  collision avoidance, and exact execution prices in details unchanged.
- Implemented: candle wick projection, 6px ring clearance, outward-only labels, and same-side merge
  clearance after radius growth. Execution prices and sizing rules are unchanged.
- Implementation commit: `1a824eb` (verification/handoff commits follow).
- Complete: 1,188 tests, `npx tsc --noEmit`, production build, and nine desktop compact/large/mobile
  panel/fullscreen/restored browser checks passed without browser errors.
- Measured ring overlaps: desktop compact panel 3 -> 0; mobile panel 6 -> 0; all nine final views
  have zero ring or label overlaps and at least 6px measured wick clearance.
- Keyboard focus, arrow navigation, pointer/touch details, execution prices, compact scaling and
  fullscreen restoration passed. No implementation work remains.
- Deployment (user-requested): merged internal main `9b35d11` (backend ops, no chart overlap) into the
  branch, then canonical push + guarded Frankfurt/Tokyo deploy of this branch tip. Verify the live
  commit with the deploy status check; 1,189 tests, tsc and build passed after the merge.
- Evidence: session files `marker-candle-baseline/` and `marker-candle-fixed/` contain screenshots and
  `metrics.json`. Reproduce using the command below; its fixtures never contact trading services.
- Backup policy for this task: update this handoff and normally push meaningful commits to the
  existing GitHub feature branch. No GitHub main/force push/PR. Internal canonical push and deployment
  only on an explicit user request (granted for this marker change).

```sh
node --experimental-strip-types scripts/check-trade-markers.mjs http://127.0.0.1:3100 OUTPUT_DIR
```

The renderer now picks parallel-channel lines, including the dashed middle line, and rectangle borders or
anchors, rather than their filled interiors. Dragging the fill pans the chart without changing saved drawing
coordinates. Ellipse and Fibonacci picking are unchanged. Existing drawing and axis cursors are retained.

Run `npm test`, `npx tsc --noEmit`, and `npm run build`. The change was also checked in Chrome on desktop
1280x900 and mobile 390x844, in normal and fullscreen charts, with real mouse or touch gestures.

If `npm run dev` fails on the Yellowstone native browser import, serve the production build instead:

```sh
ET_ROLE=web ET_STANDBY=1 POINTS_SYNC_MIN=0 DATA_DIR=/tmp/everytick-chart-preview \
  npx next start -p 3100 --hostname 127.0.0.1
```

In another shell, `node --experimental-strip-types scripts/check-drawing-toolbar.mjs http://127.0.0.1:3100 /tmp/everytick-toolbar-check`
checks drawing-toolbar behavior. To check this fix manually, drag from inside a channel away from its lines
and confirm that candles move while its saved points do not; then drag each line and an anchor. Repeat with a
rectangle, on desktop and mobile, in normal and fullscreen views.

Do not push GitHub `main`, force-push, create a PR, or deploy unless explicitly requested.
