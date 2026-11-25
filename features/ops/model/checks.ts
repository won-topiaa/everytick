/**
 * The ops engine's judgement (tested): one snapshot of every part of everytick in, one list of checks out. Each
 * check names the part, says what is wrong in plain words, and carries the first thing to do and how to undo the
 * last change that could have caused it — the system map (project doc claude/system-map-and-runbook.md) in code,
 * so the answer to "what do we look at, what do we roll back" is ready before anything breaks.
 *
 * Collected by features/ops/server/snapshot.ts; answered at /api/ops (operators only); read every minute by the
 * watchdog (deploy/everytick-watch.sh), which alerts on a check that fails twice in a row and when it recovers.
 */
export type Status = "ok" | "warn" | "fail" | "skip";
export interface Check { id: string; area: string; status: Status; says: string; first: string; undo?: string }

type Num = number | null | undefined;
export interface Snapshot {
  at: number;
  /** this host runs the Solana node (the primary); the standby has none */
  primary: boolean;
  release: string | null;
  host: { memAvailGb: Num; memTotalGb: Num; diskFreePct: Num; agaveRssGb: Num; load1: Num; cores: Num };
  web: {
    ok?: boolean; markets?: number; lag?: { max?: number };
    checks?: Record<string, { ok: boolean; note?: string }>;
    node?: { rpc?: { ok: boolean; local: boolean }[]; local?: { ok: boolean } | null; geyser?: { connected?: boolean }; tape?: { connected?: boolean; watched?: number; gaps?: { lastBeat?: number; downSince?: number } } };
    send?: { sender?: number; senderErr?: number };
    jupiter?: { paused?: boolean };
  } | null;
  worker: { ok?: boolean; lag?: { max?: number }; rssMb?: number; registry?: { tokens?: number; pulseAgeMs?: number }; geyser?: { connected?: boolean; lastSlot?: number } } | null;
  holders: { ready?: boolean; connected?: boolean; doing?: string; liveSlot?: number; lines?: number } | null;
  publicPing: { ok: boolean; ms: number } | null;
  alpha: { gate: boolean; mailKey: boolean; queued: number; failed: number } | null;
  /** the market-making service on this host (undefined: not run here; null: does not answer) */
  maker?: { ok: boolean; live?: boolean } | null;
  /** the other origin, asked through the CDN (undefined: not asked from here; null: did not answer) */
  peer?: { ok: boolean; markets?: number; relay?: boolean; note?: string } | null;
  /** days until this host's TLS certificate expires (undefined: no certificate here) */
  tlsDays?: number | null;
  /** how fresh the information traders read is (null: not read) */
  info?: { optionsAgeS: Num; releasesRead: boolean; releasesUpcoming: Num; releasesAgeS: Num; whalesAgeS: Num; whalesTracked: Num; newsAgeS: Num } | null;
}

const ROLLBACK_RELEASE = "Roll back the app: point /opt/everytick/current at the previous folder in /opt/everytick/releases (the last three are kept), then restart everytick and everytick-worker.";

export function evaluate(s: Snapshot): Check[] {
  const out: Check[] = [];
  const add = (c: Check) => out.push(c);
  const w = s.web, k = w?.checks || {};

  // ---- the site, as visitors get it
  add(!s.publicPing ? { id: "cdn.public", area: "Site", status: "skip", says: "Not checked from here.", first: "" }
    : s.publicPing.ok ? { id: "cdn.public", area: "Site", status: s.publicPing.ms > 3000 ? "warn" : "ok", says: `everytick.xyz answers through the CDN in ${s.publicPing.ms} ms.`, first: "If slow: compare /api/ping on both origins; CloudFront sends pages to et-ha (primary, then standby)." }
    : { id: "cdn.public", area: "Site", status: "fail", says: "everytick.xyz does not answer through the CDN.", first: "Ask both origins for /api/ping directly. One answering: CloudFront failover (et-ha) should already use it. Neither: restart everytick on the primary.", undo: ROLLBACK_RELEASE });

  // ---- web: pages, perps market data, orders
  add(!w ? { id: "web.process", area: "Web", status: "fail", says: "The web process did not answer its health check.", first: "systemctl restart everytick (the watchdog does this after 20 s of silence).", undo: ROLLBACK_RELEASE }
    : { id: "web.process", area: "Web", status: "ok", says: "The web process answers.", first: "" });
  if (w) add((w.markets || 0) > 0 && k.markets?.ok !== false ? { id: "perps.markets", area: "Web", status: "ok", says: `${w.markets} perps markets loaded.`, first: "" }
    : { id: "perps.markets", area: "Web", status: "fail", says: "Perps markets are not loading.", first: "Check the Phoenix data API (phoenix.api). If it is up and markets stay empty 2 minutes, restart everytick.", undo: ROLLBACK_RELEASE });
  if (w?.lag?.max != null) add(w.lag.max > 1500 ? { id: "web.loop", area: "Web", status: "warn", says: `The web process paused for ${w.lag.max} ms.`, first: "Something heavy ran on the trading path. If it repeats, look at what the last release changed in the web process." } : { id: "web.loop", area: "Web", status: "ok", says: `Longest pause ${w.lag.max} ms.`, first: "" });
  if (k.relay) add(k.relay.ok ? { id: "orders.relay", area: "Orders", status: "ok", says: "The order relay answers.", first: "" } : { id: "orders.relay", area: "Orders", status: "fail", says: "The order relay does not answer: Phoenix orders cannot be sent.", first: "The relay runs inside everytick (RELAY_PORT 8791): restart everytick.", undo: ROLLBACK_RELEASE });
  if (k.phoenix) add(k.phoenix.ok ? { id: "phoenix.api", area: "Venues", status: "ok", says: "Phoenix's data API answers.", first: "" } : { id: "phoenix.api", area: "Venues", status: "warn", says: "Phoenix's data API does not answer (" + (k.phoenix.note || "error") + "). Orders still go on chain.", first: "Their API, not ours: wait; it rate-limits now and then. Charts and books recover by themselves." });
  const sent = w?.send?.sender || 0, sentErr = w?.send?.senderErr || 0;
  if (sent + sentErr >= 10) add(sentErr / (sent + sentErr) > 0.2 ? { id: "orders.send", area: "Orders", status: "warn", says: `${sentErr} of ${sent + sentErr} sends through the staked lane failed.`, first: "Helius Sender: check its status page. Sends also go to every healthy RPC, so orders still land." } : { id: "orders.send", area: "Orders", status: "ok", says: `${sent} sends through the staked lane, ${sentErr} failed.`, first: "" });

  // ---- the Solana node (primary only)
  const rpcs = w?.node?.rpc || [];
  add(rpcs.some((r) => r.ok) ? { id: "rpc.any", area: "Node", status: "ok", says: `${rpcs.filter((r) => r.ok).length} of ${rpcs.length} RPC lanes healthy.`, first: "" }
    : { id: "rpc.any", area: "Node", status: w ? "fail" : "skip", says: "No healthy RPC lane: nothing can be read or sent.", first: "Check SOLANA_RPC in /etc/everytick/terminal.env (names only) and each endpoint's getHealth." });
  if (s.primary) {
    add(w?.node?.local?.ok ? { id: "node.health", area: "Node", status: "ok", says: "Our node is healthy and current.", first: "" }
      : { id: "node.health", area: "Node", status: "fail", says: "Our Solana node is unhealthy or behind. Trading has moved to the public RPC lanes by itself.", first: "getHealth and getSlot on 127.0.0.1:8899 against a public RPC. A restart of agave-rpc takes ~15 minutes and is the owner's call.", undo: "If it began after a change to /home/sol/start-rpc.sh, restore the newest start-rpc.sh.bak.* and restart agave-rpc (owner's call)." });
    const beat = w?.node?.tape?.gaps?.lastBeat || 0, quiet = beat ? s.at - beat : null;
    // the token tapes' stream runs only while someone watches a token or follows a wallet; the launch stream always
    const watching = (w?.node?.tape?.watched || 0) > 0;
    if (!watching) add(s.worker?.geyser?.connected ? { id: "node.stream", area: "Node", status: "ok", says: "The node's live stream is connected (no token being watched right now, so the trade tapes rest).", first: "" }
      : { id: "node.stream", area: "Node", status: "fail", says: "The node's live stream (new tokens) is not connected.", first: "Yellowstone gRPC on 127.0.0.1:10000 (inside agave-rpc). If the node is healthy, restart everytick-worker." });
    else add(quiet != null && quiet < 15_000 ? { id: "node.stream", area: "Node", status: "ok", says: "The node's live stream beats every slot.", first: "" }
      : { id: "node.stream", area: "Node", status: "fail", says: quiet == null ? "The node's live stream has not started." : `The node's live stream has been silent ${Math.round(quiet / 1000)} s. Charts, trade lists and wallet alerts are filled from history meanwhile.`, first: "Yellowstone gRPC on 127.0.0.1:10000 (inside agave-rpc). If the node is healthy and the stream stays silent, restart everytick-worker; it reconnects and reads the gap." });
    add(!s.holders ? { id: "holders.index", area: "Node", status: "fail", says: "The holder index (et-holders) does not answer. The full holder list falls back to a sentence.", first: "systemctl restart et-holders. It keeps its store and heals the gap from the node's incremental snapshot." }
      : !s.holders.ready ? { id: "holders.index", area: "Node", status: "warn", says: "The holder index is loading: " + (s.holders.doing || "") + ".", first: "Nothing to do; it answers when the load ends." }
      : !s.holders.connected ? { id: "holders.index", area: "Node", status: "warn", says: "The holder index has lost the node's stream; it heals when it reconnects.", first: "Same cause as node.stream. If only this one is silent, restart et-holders." }
      : { id: "holders.index", area: "Node", status: "ok", says: `Holder index live (${(s.holders.lines || 0).toLocaleString("en-US")} holder lines).`, first: "" });
  }

  // ---- tokens (worker)
  const wk = s.worker;
  add(!wk || wk.ok === false ? { id: "worker.process", area: "Tokens", status: "fail", says: "The token process (worker) does not answer: token lists, swaps and charts of tokens are down.", first: "systemctl restart everytick-worker (the watchdog does this after 20 s).", undo: ROLLBACK_RELEASE }
    : { id: "worker.process", area: "Tokens", status: (wk.lag?.max || 0) > 3000 ? "warn" : "ok", says: `Worker up, ${wk.registry?.tokens?.toLocaleString("en-US") || 0} tokens known, longest pause ${wk.lag?.max ?? 0} ms.`, first: (wk.lag?.max || 0) > 3000 ? "A heavy job blocked the worker; if it repeats, look at the last release's worker changes." : "" });
  const pulse = wk?.registry?.pulseAgeMs;
  if (pulse != null) add(pulse > 600_000 ? { id: "tokens.fresh", area: "Tokens", status: "fail", says: `The token list has not refreshed for ${Math.round(pulse / 60000)} minutes.`, first: "Jupiter's token API or our budget for it (jupiter.budget). Restart everytick-worker if Jupiter answers." }
    : pulse > 120_000 ? { id: "tokens.fresh", area: "Tokens", status: "warn", says: `The token list is ${Math.round(pulse / 1000)} s old.`, first: "Usually Jupiter being slow; it catches up." }
    : { id: "tokens.fresh", area: "Tokens", status: "ok", says: "The token list is fresh.", first: "" });
  if (w?.jupiter) add(w.jupiter.paused ? { id: "jupiter.budget", area: "Tokens", status: "warn", says: "Jupiter calls are paused (rate limit reached).", first: "It resumes by itself within the minute. If it is constant, the free tier is too small: JUP_API_KEY in the env file." } : { id: "jupiter.budget", area: "Tokens", status: "ok", says: "Jupiter calls within budget.", first: "" });

  // ---- the host
  const h = s.host;
  // by share of the machine: the primary has 247 GB, the standby 4
  const memShare = h.memAvailGb != null && h.memTotalGb ? h.memAvailGb / h.memTotalGb : null;
  if (h.memAvailGb != null && memShare != null) add(memShare < 0.08 ? { id: "host.memory", area: "Host", status: "fail", says: `Only ${h.memAvailGb.toFixed(0)} GB memory left${h.agaveRssGb ? ` (node ${h.agaveRssGb.toFixed(0)} GB)` : ""}.`, first: "The node peaks on restarts; et-holders is capped at 24 GB. Stop et-holders first if the node is near the limit." }
    : memShare < 0.15 ? { id: "host.memory", area: "Host", status: "warn", says: `${h.memAvailGb.toFixed(0)} GB memory left.`, first: "Watch it; the node's restart peak is ~220 GB." }
    : { id: "host.memory", area: "Host", status: "ok", says: `${h.memAvailGb.toFixed(0)} GB of ${h.memTotalGb?.toFixed(0) ?? "?"} GB free${h.agaveRssGb ? `, node ${h.agaveRssGb.toFixed(0)} GB` : ""}.`, first: "" });
  if (h.diskFreePct != null) add(h.diskFreePct < 10 ? { id: "host.disk", area: "Host", status: "fail", says: `Disk ${h.diskFreePct.toFixed(0)}% free.`, first: "Ledger and snapshots grow first; then /mnt/solana/holders. Nothing is deleted without the owner." }
    : h.diskFreePct < 20 ? { id: "host.disk", area: "Host", status: "warn", says: `Disk ${h.diskFreePct.toFixed(0)}% free.`, first: "Plan space before it is urgent." }
    : { id: "host.disk", area: "Host", status: "ok", says: `Disk ${h.diskFreePct.toFixed(0)}% free.`, first: "" });

  // ---- the market maker (primary), the other origin, the certificate
  if (s.maker !== undefined) add(s.maker?.ok ? { id: "maker.process", area: "Orders", status: "ok", says: `The market-making service answers (${s.maker.live ? "live allowed" : "paper only"}).`, first: "" }
    : { id: "maker.process", area: "Orders", status: "fail", says: "The market-making service (everytick-maker, :8793) does not answer.", first: "systemctl restart everytick-maker. Its keys and books are kept in the data folder.", undo: ROLLBACK_RELEASE });
  if (s.peer !== undefined) add(!s.peer ? { id: "peer.origin", area: "Site", status: "fail", says: "The standby origin does not answer: if this host fails, visitors land nowhere.", first: "On the standby: systemctl status everytick nginx; its own ops engine says more (/var/lib/everytick/ops.json there)." }
    : !s.peer.ok ? { id: "peer.origin", area: "Site", status: "warn", says: "The standby origin answers but is not ready to take over: " + (s.peer.note || (s.peer.relay === false ? "its order relay fails" : (s.peer.markets || 0) === 0 ? "no perps markets" : "unhealthy")) + ".", first: "Read the standby's ops engine (/var/lib/everytick/ops.json there). It takes visitors only when this host fails." }
    : { id: "peer.origin", area: "Site", status: "ok", says: `The standby origin is ready to take over (${s.peer.markets ?? "?"} markets, relay answers).`, first: "" });
  if (s.tlsDays !== undefined) add(s.tlsDays == null ? { id: "tls.cert", area: "Site", status: "warn", says: "The TLS certificate could not be read.", first: "ls /etc/letsencrypt/live/; certbot certificates" }
    : s.tlsDays < 7 ? { id: "tls.cert", area: "Site", status: "fail", says: `The TLS certificate expires in ${Math.max(0, Math.floor(s.tlsDays))} days.`, first: "certbot renew --nginx; then systemctl reload nginx. It renews itself at 30 days left: a failure means port 80 or DNS changed." }
    : s.tlsDays < 20 ? { id: "tls.cert", area: "Site", status: "warn", says: `The TLS certificate expires in ${Math.floor(s.tlsDays)} days and has not renewed itself.`, first: "certbot renew --dry-run shows why." }
    : { id: "tls.cert", area: "Site", status: "ok", says: `TLS certificate good for ${Math.floor(s.tlsDays)} more days.`, first: "" });

  // ---- the information traders read: is it moving?
  const i = s.info;
  if (i) {
    const m = (x: number) => Math.round(x / 60);
    add(i.optionsAgeS == null ? { id: "info.options", area: "Information", status: "fail", says: "BTC options levels could not be read.", first: "Deribit's public API from the web process: features/asset/server/options.ts. Levels keep the last good snapshot." }
      : i.optionsAgeS > 600 ? { id: "info.options", area: "Information", status: "fail", says: `BTC options levels are ${m(i.optionsAgeS)} minutes old.`, first: "Deribit refreshes every 45 s and BTC/ETH/SOL are kept warm: a stop means Deribit refuses us (try its API from the host)." }
      : i.optionsAgeS > 180 ? { id: "info.options", area: "Information", status: "warn", says: `BTC options levels are ${m(i.optionsAgeS)} minutes old.`, first: "Usually one slow refresh; it catches up." }
      : { id: "info.options", area: "Information", status: "ok", says: `BTC options levels ${Math.round(i.optionsAgeS)} s old.`, first: "" });
    add(!i.releasesRead ? { id: "info.releases", area: "Information", status: "fail", says: "The release calendar (CPI, jobs, Fed) could not be read.", first: "Worker /api/worker/releases: BLS, BEA, Fed and FRED. Charts lose their release marks and the 'in 30 min' notes." }
      : !i.releasesUpcoming ? { id: "info.releases", area: "Information", status: "warn", says: "No upcoming market-moving release is known: the agencies' schedules were not read.", first: "BLS/BEA/Fed schedule pages changed or refused us; see features/asset/server/releases.ts." }
      : { id: "info.releases", area: "Information", status: "ok", says: `${i.releasesUpcoming} market-moving releases ahead are known.`, first: "" });
    add(i.whalesAgeS == null || !i.whalesTracked ? { id: "info.whales", area: "Information", status: "fail", says: "Whale positions are not being read.", first: "features/perps/server/whales.ts reads Phoenix accounts through the RPC lanes; check rpc.any and phoenix.api." }
      : i.whalesAgeS > 600 ? { id: "info.whales", area: "Information", status: "fail", says: `Whale positions last read ${m(i.whalesAgeS)} minutes ago.`, first: "The whale scan stopped: restart everytick if RPC is healthy." }
      : i.whalesAgeS > 120 ? { id: "info.whales", area: "Information", status: "warn", says: `Whale positions last read ${m(i.whalesAgeS)} minutes ago.`, first: "A slow scan; it catches up." }
      : { id: "info.whales", area: "Information", status: "ok", says: `${i.whalesTracked} whales tracked, read ${Math.round(i.whalesAgeS)} s ago (their liquidation prices draw the liquidation levels).`, first: "" });
    if (i.newsAgeS != null) add(i.newsAgeS > 86400 ? { id: "info.news", area: "Information", status: "warn", says: `The newest BTC headline is ${Math.round(i.newsAgeS / 3600)} hours old.`, first: "The news feeds (RSS) may have stopped; see /api/live/news." } : { id: "info.news", area: "Information", status: "ok", says: `Newest BTC headline ${Math.round(i.newsAgeS / 3600)} h old.`, first: "" });
  }

  // ---- the closed alpha
  if (s.alpha) {
    add(s.alpha.gate ? { id: "alpha.gate", area: "Alpha", status: "ok", says: "Trading is open to testers with a code.", first: "" } : { id: "alpha.gate", area: "Alpha", status: "warn", says: "The alpha lock is off: anyone can trade.", first: "ALPHA_SECRET missing or ALPHA_GATE=0 in /etc/everytick/terminal.env on this host." });
    add(!s.alpha.mailKey ? { id: "alpha.mail", area: "Alpha", status: "warn", says: "Mail cannot go out (no RESEND_API_KEY on this host).", first: "Only the primary sends mail; on the standby this is expected." }
      : s.alpha.failed > 0 ? { id: "alpha.mail", area: "Alpha", status: "warn", says: `${s.alpha.failed} invite or confirmation mails failed after five tries in the last day.`, first: "Resend dashboard → Emails: bounced addresses are expected; many failures mean the key or domain broke." }
      : { id: "alpha.mail", area: "Alpha", status: "ok", says: s.alpha.queued ? `${s.alpha.queued} mails waiting to go out.` : "Mail is working; nothing waiting.", first: "" });
  }
  return out;
}

/** The checks worth waking someone for: failing now. */
export const failing = (cs: Check[]) => cs.filter((c) => c.status === "fail");
export function summary(cs: Check[]): { ok: boolean; fail: number; warn: number; text: string } {
  const f = failing(cs), wn = cs.filter((c) => c.status === "warn");
  return { ok: !f.length, fail: f.length, warn: wn.length, text: f.length ? f.map((c) => c.id + ": " + c.says).join(" | ") : wn.length ? wn.map((c) => c.id).join(", ") + " to watch" : "all good" };
}
