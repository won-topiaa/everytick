/**
 * What a page asks for before its code has arrived.
 *
 * The terminal's code takes a second or more to download and start; its first data need not wait for that. The
 * page head runs `earlyPlan` (as an inline script, see `earlyScript`) the moment the HTML is read: it sets the
 * look, so the first paint is already the right one, and sends the requests the page is about to make. The app
 * picks the answers up: candles from `window.__etEarly` (features/perps/useLive.ts, features/charts/TokenChart.tsx),
 * the rest from `window.__etPre` (lib/sharedjson.ts). A wrong guess costs one request.
 *
 * `earlyPlan` is sent to the browser as its own source text. So: no imports, nothing from outside the function,
 * and only plain constructs (var, function, indexOf) that no compiler needs a helper for.
 *
 * - /trade (the previous terminal): ?market= or the last market, the last timeframe, SOL 1m otherwise.
 * - /t/<mint>: that token's one-minute candles.
 * - /os (the terminal): the look; the market list; the candles and the book of the chart on the board that is
 *   about to be shown (the board last on screen, its group-A market, its chart's timeframe; a link to a market moves the board
 *   to it, as features/os/model/boards.ts withMarket does; a first visit gets SOL on five minutes).
 */
export interface EarlyPlan { look: string | null; key: string | null; url: string | null; pre: string[] }

export function earlyPlan(path: string, search: string, read: (key: string) => string | null): EarlyPlan {
  var out: EarlyPlan = { look: null, key: null, url: null, pre: [] };
  var q = new URLSearchParams(search), s: string, i: number;
  // Every screen of the product wears the terminal's design language (the landing page and the pages people land on
  // from a shared card keep their own). It was only /os: every other page was the old site.
  if (!/^\/($|alpha|s\/|r\/)/.test(path)) out.look = read("os-look") === "day" ? "day" : "night";
  var candles = function (symbol: string, sec: number) {
    if (sec === 604800) sec = 86400;
    out.key = symbol + ":" + sec; out.url = "/api/live/candles?symbol=" + encodeURIComponent(symbol) + "&interval=" + sec + (sec >= 60 && sec < 86400 ? "&view=opening" : "");
    // on the terminal the market's book is shown beside its chart: asked for now as well
    if (path === "/os") out.pre.push("/api/live/book?symbol=" + encodeURIComponent(symbol));
  };
  if (path === "/trade") {
    s = q.get("market") || read("et-symbol") || "SOL"; i = Number(read("et-interval"));
    if ([1, 15, 60, 300, 900, 3600, 14400, 86400, 604800].indexOf(i) < 0) i = 60;
    if (/^[A-Za-z0-9:._-]{1,24}$/.test(s)) candles(s, i);
    return out;
  }
  var m = /^\/t\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (m) { out.key = "tk:" + m[1] + ":900"; out.url = "/api/tokens/" + m[1] + "/candles?interval=900"; return out; }
  if (path === "/os") {
    out.pre.push("/api/live/markets");
    var ids: string[] = [], ws: { template?: string; widgets?: { kind?: string; link?: string | null; symbol?: string; props?: { interval?: unknown } }[]; links?: { [group: string]: string } } | null = null;
    try { var list = JSON.parse(read("os-boards") || "[]"); if (list && list.length) for (var n = 0; n < list.length; n++) if (typeof list[n] === "string") ids.push(list[n]); } catch (e) { ids = []; }
    var id = read("os-board"); if (!id || ids.indexOf(id) < 0) id = ids[0] || null;
    try { ws = id ? JSON.parse(read("et-ws:" + id) || "null") : null; } catch (e) { ws = null; }
    var asked = (q.get("market") || "").replace(/^\s+|\s+$/g, "").toUpperCase(); if (!/^[A-Z0-9]{1,15}$/.test(asked)) asked = "";
    // a shared board (?ws=) opens as a copy the head cannot know: only the market list is asked for
    if (q.get("ws")) return out;
    var token = (q.get("token") || "").trim();
    var tokenPage = function (mint: string) {
      out.key = "tk:" + mint + ":900";
      out.url = "/api/tokens/" + mint + "/candles?interval=900";
    };
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(token)) { tokenPage(token); return out; }
    var place = q.get("board");
    if (place && (!ws || ws.template !== "os-" + place)) {
      ws = null;
      for (var index = 0; index < ids.length; index++) {
        try {
          var candidate = JSON.parse(read("et-ws:" + ids[index]) || "null");
          if (candidate && candidate.template === "os-" + place) { ws = candidate; break; }
        } catch (e) { /* skip an unreadable board */ }
      }
    }
    var equity = place === "stocks" || !!ws && (ws.template === "stocks" || ws.template === "os-stocks");
    var equityPage = function (symbol: string, sec: number) {
      if ([60, 300, 900, 3600, 14400, 86400].indexOf(sec) < 0) return;
      out.pre.push("/api/stocks/candles?symbol=" + encodeURIComponent(symbol) + "&interval=" + sec);
    };
    if (!ws || !ws.widgets || !ws.links) {
      if (equity) equityPage(asked || "NVDA", 300);
      else if (!place || place === "home") candles(asked || "SOL", 300);
      return out;
    }
    var follows = false, chart = null;
    for (var k = 0; k < ws.widgets.length; k++) {
      var w = ws.widgets[k];
      if (w && w.link === "a") follows = true;
      if (w && w.kind === "chart" && !chart) chart = w;
    }
    // a board that follows no market is left alone and the market opens on a Trade board: its chart, five minutes
    if (asked && !follows && !equity) { candles(asked, 300); return out; }
    if (!chart) return out;
    s = (chart.link ? (asked && chart.link === "a" ? asked : ws.links[chart.link]) : chart.symbol) || "SOL";
    i = Number(chart.props && chart.props.interval) || 300;
    if (/^tk:[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) tokenPage(s.slice(3));
    else if (equity && /^[A-Z0-9][A-Z0-9.-]{0,18}$/.test(s)) equityPage(s, i >= 604800 ? 86400 : Math.max(60, i));
    else if (/^[A-Za-z0-9:._-]{1,24}$/.test(s) && i > 0 && Math.floor(i) === i) candles(s, Math.min(604800, i));
  }
  return out;
}

/** What the page head does with the plan. Also plain: it is sent as text beside `earlyPlan`. */
export function earlyRun(plan: EarlyPlan): void {
  var w = window as unknown as { __etEarly?: unknown; __etPre?: { [url: string]: { at: number; p: Promise<unknown> } } };
  if (plan.look) { var root = document.documentElement; root.dataset.os = plan.look; root.dataset.theme = plan.look === "day" ? "light" : "dark"; }
  var json = function (url: string) { var p = fetch(url, { signal: AbortSignal.timeout(8000) }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }); p.catch(function () { /* the app asks again */ }); return p; };
  w.__etPre = w.__etPre || {};
  // the candles are also filed under their address, so a second block of the same market shares them (lib/sharedjson.ts)
  if (plan.key && plan.url) { var c = json(plan.url); w.__etEarly = { key: plan.key, url: plan.url, at: Date.now(), p: c }; w.__etPre[plan.url] = { at: Date.now(), p: c }; }
  for (var n = 0; n < plan.pre.length; n++) w.__etPre[plan.pre[n]] = { at: Date.now(), p: json(plan.pre[n]) };
}

/** The inline script for the page head: the two functions above, as they are, run on this page. */
export function earlyScript(): string {
  return "try{(" + earlyRun.toString() + ")((" + earlyPlan.toString() + ")(location.pathname,location.search,function(k){try{return localStorage.getItem(k)}catch(e){return null}}))}catch(e){}";
}
