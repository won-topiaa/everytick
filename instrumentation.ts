export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { ROLE } = await import("./lib/server/role");
  const gInst = globalThis as unknown as { __etStopping?: boolean; __etShutdownWired?: boolean; __etRelayStop?: () => void };
  if (!gInst.__etShutdownWired) {
    gInst.__etShutdownWired = true;
    let lastUnhandledAt = 0;
    process.on("unhandledRejection", (reason) => {
      const now = Date.now();
      if (now - lastUnhandledAt < 5000) return;
      lastUnhandledAt = now;
      const msg = reason instanceof Error ? `${reason.name}: ${reason.message} | ${(reason.stack || "").split("\n")[1]?.trim() || ""}` : String(reason);
      console.warn("[runtime] caught unhandledRejection:", msg);
    });
    const gracefulStop = (sig: string) => {
      if (gInst.__etStopping) return;
      gInst.__etStopping = true;
      try { gInst.__etRelayStop?.(); } catch { /* ignore */ }
      import("./lib/server/subscription-stream")
        .then(({ closeAllSseStreams }) => { closeAllSseStreams(); })
        .catch(() => undefined);
      console.log(`[shutdown] ${ROLE} received ${sig}; closing streams & exiting cleanly`);
      setTimeout(() => process.exit(0), 900).unref?.();
    };
    process.on("SIGTERM", () => gracefulStop("SIGTERM"));
    process.on("SIGINT", () => gracefulStop("SIGINT"));
  }
  await import("./lib/server/looplag");
  (await import("./lib/server/rpc")).startRpcProbe();
  // Token state lives in the route bundle's module instance, so it is started by a request to this process,
  // not by importing it here (instrumentation is bundled separately and would get its own empty copy).
  const warmTokens = () => setTimeout(() => { fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/tokens/pulse`).then((r) => r.arrayBuffer()).catch(() => undefined); }, 1500).unref?.();
  // the Telegram bot: one reader per token, so the primary's worker only (features/telegram/server/bot.ts)
  if (ROLE !== "web" && process.env.ET_STANDBY !== "1" && process.env.TG_BOT_TOKEN) import("./features/telegram/server/bot").then((m) => m.startBot()).catch(() => undefined);
  // chart alerts (drawings, indicators) are watched beside the bot, said through it when it runs (features/alerts/server/monitor.ts)
  if (ROLE !== "web" && process.env.ET_STANDBY !== "1") import("./features/alerts/server/monitor").then((m) => m.startChartAlerts()).catch((error) => console.error("[chart alerts] initialization failed", error));
  // the news engine lives in the route's module (like the token state): one request to this process starts it
  // Jupiter Perps' open positions are found and followed in the worker (a 330 MB scan each quarter hour); the web
  // process asks it for them (features/perps/server/jupliq.ts)
  if (ROLE === "worker" && process.env.ET_STANDBY !== "1") import("./features/perps/server/jupliq").then((m) => m.jupLiq()).catch(() => undefined);
  if (ROLE !== "web") setTimeout(() => { fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/worker/news/front`).then((r) => r.arrayBuffer()).catch(() => undefined); }, 4000).unref?.();
  // the first visitor after a start should not be the one who waits for a cold read (measured 18 Nov 2026: the
  // releases calendar 7.6 s, the front page's panel 1.2 s): each is asked for once here, one after another
  if (ROLE !== "web") setTimeout(async () => {
    const selfOrigin = `http://127.0.0.1:${process.env.PORT || 3000}`;
    for (const path of ["/api/worker/releases", "/api/worker/front", "/api/worker/lpyields", "/api/tokens/stocks?part=tradable", "/api/tokens/stocks?part=tradable&slim=1"]) {
      await fetch(`${selfOrigin}${path}`, { signal: AbortSignal.timeout(30_000) }).then((r) => r.arrayBuffer()).catch(() => undefined);
    }
    setInterval(() => {
      fetch(`${selfOrigin}/api/tokens/stocks?part=tradable`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.arrayBuffer()).catch(() => undefined);
      fetch(`${selfOrigin}/api/tokens/stocks?part=tradable&slim=1`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.arrayBuffer()).catch(() => undefined);
    }, 22_000).unref?.();
  }, 8000).unref?.();
  // what every venue quotes, written down every hour (features/perps/server/markethistory.ts)
  if (ROLE !== "web") Promise.all([import("./features/perps/server/markethistory"), import("./features/perps/server/venues")]).then(([h, v]) => h.startVenueLog(() => v.venuesBoard())).catch(() => undefined);
  if (ROLE !== "web") (await import("./features/stocks/server/equityCare")).startEquityCare();
  // whales (~71k Phoenix accounts GPA scan), liquidation maps, and deterministic Scout observation collector run in worker only
  if (ROLE !== "web") {
    setTimeout(() => { import("./features/perps/server/whales").then(({ whales }) => whales()).catch(() => undefined); }, 6000).unref?.();
    setTimeout(() => { import("./features/perps/server/liqmap").then(({ liqMaps }) => liqMaps()).catch(() => undefined); }, 9000).unref?.();
    if (process.env.ET_STANDBY !== "1") {
      setTimeout(() => { import("./features/scout/server/collect").then(({ startCollector }) => startCollector()).catch(() => undefined); }, 15_000).unref?.();
    }
  }
  // points: every registered wallet is re-scored on a schedule in worker (or dev all), never stalling web event loop
  if (ROLE !== "web" && process.env.POINTS_SYNC_MIN !== "0") {
    const { syncAll } = await import("./features/points/server/db");
    const every = Math.max(5, Number(process.env.POINTS_SYNC_MIN || 15)) * 60_000;
    let running = false;
    setInterval(() => {
      if (running) return;
      running = true;
      syncAll().catch(() => undefined).finally(() => { running = false; });
    }, every).unref?.();
  }
  if (ROLE === "worker") { warmTokens(); return; } // the worker never touches the trading path
  const { live } = await import("./features/perps/server/live");
  if (ROLE === "web") { const { startPulseMirror, startWhalesMirror } = await import("./features/markets/server/initial"); startPulseMirror(); startWhalesMirror(); }
  else warmTokens();
  try { live(); } catch { /* the market routes report the failure */ }
  const { spawn } = await import("node:child_process");
  const path = await import("node:path");
  const root = process.env.APP_ROOT || process.cwd();
  const script = path.join(root, "relay", "server.mjs");
  // the order service runs beside the app and comes back by itself if it dies (backoff 1 s → 30 s), never respawning during SIGTERM shutdown
  let delay = 1000;
  let relayChild: ReturnType<typeof spawn> | null = null;
  let relayTimer: ReturnType<typeof setTimeout> | null = null;
  gInst.__etRelayStop = () => {
    if (relayTimer) { clearTimeout(relayTimer); relayTimer = null; }
    if (relayChild && !relayChild.killed) { try { relayChild.kill("SIGTERM"); } catch { /* ignore */ } }
  };
  const start = () => {
    if (gInst.__etStopping) return;
    const startedAt = Date.now();
    const child = spawn(process.execPath, [script], { cwd: root, env: process.env, stdio: "inherit" });
    relayChild = child;
    child.on("exit", (code) => {
      if (relayChild === child) relayChild = null;
      if (gInst.__etStopping) return;
      if (Date.now() - startedAt > 60_000) delay = 1000;
      console.error("[relay] exited with " + code + "; restarting in " + delay + " ms");
      relayTimer = setTimeout(() => { relayTimer = null; start(); }, delay);
      relayTimer.unref?.();
      delay = Math.min(30_000, delay * 2);
    });
  };
  start();
  // StockMesh keep-warm: keeps 127.0.0.1:19193 coherent liquidity lanes 10/10 ready 24/7 (<0.8% of 1M/12h budget)
  if (process.env.ET_STANDBY !== "1" && process.env.SKEW_STOCKLANA_ENGINE_URL && process.env.SKEW_STOCKLANA_ENGINE_TOKEN) {
    setTimeout(() => {
      import("./features/stocks/server/stockmesh/stocklana-execution").then(({ stocklanaStatus }) => {
        void stocklanaStatus().catch(() => undefined);
        setInterval(() => { void stocklanaStatus().catch(() => undefined); }, 6_000).unref?.();
      }).catch(() => undefined);
    }, 2000).unref?.();
  }
  // options & prediction: default tabs answer from pre-encoded memory (<2 ms) on the first visit
  setTimeout(() => {
    const webOrigin = `http://127.0.0.1:${process.env.PORT || 3000}`;
    if (process.env.ET_STANDBY !== "1") {
      fetch(`${webOrigin}/api/perps/intents?owner=11111111111111111111111111111111`, { signal: AbortSignal.timeout(5000) }).then((r) => r.arrayBuffer()).catch(() => undefined);
    }
    import("./features/asset/server/options").then(async ({ snapshot, board }) => {
      await snapshot("BTC").catch(() => undefined);
      await board().catch(() => undefined);
    }).catch(() => undefined);
    const warmPredict = () => {
      fetch(`${webOrigin}/api/predict/events?provider=polymarket&category=trending`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.arrayBuffer()).catch(() => undefined);
      fetch(`${webOrigin}/api/predict/events?provider=kalshi&category=trending`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.arrayBuffer()).catch(() => undefined);
    };
    warmPredict();
    setInterval(warmPredict, 20_000).unref?.();
  }, 4000).unref?.();
  // the markets' own history is written from the first minutes, not from the first visitor
  setTimeout(() => { Promise.all([import("./features/perps/server/markethistory"), import("./features/perps/server/live")]).then(([h, l]) => h.startTickLog(() => l.live().list())).catch(() => undefined); }, 9000).unref?.();
  // points background sync runs in worker (or dev ROLE=all) below, never on the web trading hot path
}
