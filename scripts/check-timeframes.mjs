// Switches timeframes on the trade page and compares the last candle on screen with the API for that timeframe.
// Catches a chart left showing another timeframe's candles.  node scripts/check-timeframes.mjs [origin]
import { chromium } from "playwright-core";
const b = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto((process.argv[2] || "http://127.0.0.1:3110") + "/trade", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(6000);
const r = await p.evaluate(async () => {
  const w = (ms) => new Promise((r) => setTimeout(r, ms));
  const sym = (document.body.innerText.match(/([A-Z0-9]+)-PERP/) || [])[1];
  const click = (t) => { const b = [...document.querySelectorAll(".toolbar button")].find((x) => x.textContent.trim() === t); b && b.click(); return !!b; };
  const leg = () => { const m = document.body.innerText.match(/O ([\d,.]+) H ([\d,.]+) L ([\d,.]+) C ([\d,.]+)/); return m ? m.slice(1, 4).map((x) => +x.replace(/,/g, "")) : null; };
  const SEC = { "1m": 60, "5m": 300, "1H": 3600, "4H": 14400, "1D": 86400 };
  const want = async (t) => { const j = await fetch(`/api/live/candles?symbol=${sym}&interval=${SEC[t]}`).then((r) => r.json()); const n = j.cols.t.length - 1; return [j.cols.o[n], j.cols.h[n], j.cols.l[n]]; };
  const out = { sym, rows: [] };
  for (const [seq, settle] of [[["1m", "1D"], 2500], [["1D", "4H", "1D"], 2500], [["1m", "5m", "1m", "1D"], 2500], [["1D", "1m"], 2500], [["1H", "1D", "1H"], 2500]]) {
    for (const t of seq.slice(0, -1)) { click(t); await w(300); }
    const last = seq[seq.length - 1]; click(last); await w(settle);
    const got = leg(), exp = await want(last);
    // the open must match exactly; high and low may only be wider than history by live trades
    const ok = !!got && Math.abs(got[0] - exp[0]) < 1e-6 * exp[0] + 0.011 && got[1] >= exp[1] - 0.011 && got[2] <= exp[2] + 0.011;
    out.rows.push({ seq: seq.join(">"), got, exp, ok });
  }
  return out;
});
console.log(r.sym); for (const x of r.rows) console.log(x.ok ? "OK  " : "FAIL", x.seq.padEnd(16), "legend", JSON.stringify(x.got), "api", JSON.stringify(x.exp));
await b.close();
if (r.rows.some((x) => !x.ok)) process.exit(1);
