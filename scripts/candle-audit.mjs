// Empty and broken candles, read from the API the charts draw from (the same bytes a chart gets).
//   node scripts/candle-audit.mjs [origin]          (default https://everytick.xyz)
// For every perps market (1m, 15m) and the most traded tokens plus majors (1m, 15m) it counts, in the last 300 bars:
//   gap    — a step between two bars longer than the interval: minutes the chart shows nothing for;
//   flat   — a bar with open = high = low = close and no volume: a filler, drawn as a dash;
//   broken — a price that is missing, zero or negative, or high below low, or open/close outside high–low;
//   stale  — the newest bar older than three intervals while the market is trading.
// A quiet market legitimately has gaps; a gap in BTC's minutes does not. Rows are sorted by what is worth a look.
const base = (process.argv[2] || "https://everytick.xyz").replace(/\/$/, "");
const get = (u) => fetch(base + u, { headers: { "user-agent": "et-candle-audit" }, signal: AbortSignal.timeout(20000) }).then((r) => r.json()).catch(() => null);
const cols = (j) => { const c = j?.cols; if (c?.t) return c.t.map((t, i) => ({ t, o: c.o[i], h: c.h[i], l: c.l[i], c: c.c[i], v: c.v[i] })); return (j?.bars || []).map((b) => ({ t: b.time ?? b.t, o: b.open ?? b.o, h: b.high ?? b.h, l: b.low ?? b.l, c: b.close ?? b.c, v: b.volume ?? b.v })); };
function judge(bars, sec, now) {
  const last = bars.slice(-300);
  let gaps = 0, missing = 0, flat = 0, broken = 0;
  for (let i = 0; i < last.length; i++) {
    const b = last[i];
    if (![b.o, b.h, b.l, b.c].every((x) => Number.isFinite(x) && x > 0) || b.h < b.l || b.o > b.h * 1.0000001 || b.o < b.l * 0.9999999 || b.c > b.h * 1.0000001 || b.c < b.l * 0.9999999) broken++;
    if (b.o === b.h && b.h === b.l && b.l === b.c && !(b.v > 0)) flat++;
    if (i && last[i].t - last[i - 1].t > sec) { gaps++; missing += Math.round((last[i].t - last[i - 1].t) / sec) - 1; }
  }
  const age = last.length ? now - last[last.length - 1].t : null;
  return { n: last.length, gaps, missing, flat, broken, ageS: age, stale: age != null && age > 3 * sec };
}
const now = Math.floor(Date.now() / 1000);
const rows = [];
const markets = (await get("/api/live/markets")) || [];
const list = Array.isArray(markets) ? markets : markets.markets || [];
const pool = async (items, n, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const x = items[i++]; await fn(x); } })); };
await pool(list.flatMap((m) => [60, 900].map((sec) => [m, sec])), 6, async ([m, sec]) => {
  const j = await get(`/api/live/candles?symbol=${encodeURIComponent(m.symbol)}&interval=${sec}`);
  rows.push({ what: "perp " + m.symbol, sec, closed: !!m.session && m.session !== "open", ...judge(cols(j), sec, now) });
});
const tr = await get("/api/tokens/trending"), pu = await get("/api/tokens/pulse");
const majors = { SOL: "So11111111111111111111111111111111111111112", JUP: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", BONK: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", WIF: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" };
const tokens = [...Object.entries(majors), ...((tr?.trending || tr?.items || []).slice(0, 12).map((t) => [t.symbol, t.mint])), ...((pu?.migrated || []).slice(0, 6).map((t) => [t.symbol, t.mint]))];
await pool(tokens.flatMap((t) => [60, 900].map((sec) => [t, sec])), 4, async ([[sym, mint], sec]) => {
  let j = null;
  for (let k = 0; k < 6; k++) { j = await get(`/api/tokens/${mint}/candles?interval=${sec}`); if (!j?.loading) break; await new Promise((r) => setTimeout(r, 1500)); }
  rows.push({ what: "token " + sym, sec, closed: false, ...judge(cols(j), sec, now) });
});
if (process.env.EMPTY) for (const r of rows.filter((r) => !r.n)) console.log("EMPTY", r.what, r.sec);
const score = (r) => r.broken * 100 + (r.stale && !r.closed ? 50 : 0) + r.missing + r.flat;
rows.sort((a, b) => score(b) - score(a));
console.log("what                 int  bars gaps missing flat broken age_s  stale");
for (const r of rows.slice(0, Number(process.env.TOP || 40))) console.log(`${r.what.padEnd(20).slice(0, 20)} ${String(r.sec).padStart(4)} ${String(r.n).padStart(5)} ${String(r.gaps).padStart(4)} ${String(r.missing).padStart(7)} ${String(r.flat).padStart(4)} ${String(r.broken).padStart(6)} ${String(r.ageS ?? "-").padStart(6)}  ${r.stale ? (r.closed ? "closed" : "STALE") : ""}`);
const sum = (k) => rows.reduce((s, r) => s + (typeof r[k] === "boolean" ? (r[k] && !r.closed ? 1 : 0) : r[k]), 0);
console.log(`\n${rows.length} series · gaps ${sum("gaps")} · missing bars ${sum("missing")} · flat ${sum("flat")} · broken ${sum("broken")} · stale ${sum("stale")} · empty series ${rows.filter((r) => !r.n).length}`);
