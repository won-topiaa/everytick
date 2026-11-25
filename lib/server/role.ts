/**
 * Process roles. One build, started twice in production:
 *
 *   web     the trading path: pages, market data hub, order relay, send, accounts, points. Nothing here may
 *           ever do bulk work — a busy event loop is a frozen exchange.
 *   worker  everything heavy and optional: the token registry (every mint on Solana), Geyser discovery, tick
 *           tapes, icons, share cards, swap routing, holdings. nginx sends /api/tokens, /api/swap, /api/card,
 *           /api/wallet and /s here; if the worker is down nginx falls back to web, which answers those
 *           routes in a reduced way (no registry) instead of failing.
 *   all     both in one process (local development, tests).
 */
export const ROLE: "web" | "worker" | "all" = process.env.ET_ROLE === "worker" ? "worker" : process.env.ET_ROLE === "web" ? "web" : "all";
export const WORKER_URL = (process.env.WORKER_URL || "http://127.0.0.1:3111").replace(/\/$/, "");
export const WEB_URL = (process.env.WEB_URL || "http://127.0.0.1:3110").replace(/\/$/, "");
