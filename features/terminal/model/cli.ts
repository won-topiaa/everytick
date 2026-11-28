import { parseAmount } from "../../../lib/amount.ts";
/**
 * The terminal's command line: one line of text → one action, with a plain-words preview before it runs.
 *
 *   buy 0.5 sol                market
 *   sell $250 btc @ 73500      limit (a dollar amount is turned into size at the price it will trade at)
 *   buy 1 @ bid                limit at the bid; also ask, mid, -0.5% (from the mark), bid-0.1
 *   buy 1 sol @ 82 post        post-only; "ro" = reduce only
 *   chase buy 2 sol            maker order that follows the touch; "max 0.5%" and "for 10m" bound it
 *   twap sell 5 sol 30m x10    ten market slices over thirty minutes
 *   scale buy 10 sol 80-82 x8  eight limit orders from 80 to 82
 *   swarm buy 10 sol 81-82 20m x15
 *   close [sol] [50%] · flip [sol] · cancel [sol|all] · tp 90 · sl 78 · go nvda · stop [n|all]
 *
 * Pure: the caller supplies what the market looks like. Nothing is sent from here.
 */
export type Side = "long" | "short";
export interface CliMarket { symbol: string; mark: number | null; bid?: number | null; ask?: number | null; tick: number; lotDp: number; dp: number; postOnly?: boolean }
export interface CliCtx { symbol: string; markets: CliMarket[] }

export type Command =
  | { kind: "order"; side: Side; symbol: string; size: number; price: number | null; post: boolean; reduceOnly: boolean }
  | { kind: "chase"; side: Side; symbol: string; size: number; maxMove: number | null; timeoutMs: number }
  | { kind: "twap"; side: Side; symbol: string; size: number; durationMs: number; slices: number }
  | { kind: "scale"; side: Side; symbol: string; size: number; from: number; to: number; count: number }
  | { kind: "swarm"; side: Side; symbol: string; size: number; from: number; to: number; durationMs: number; count: number }
  | { kind: "close"; symbol: string; fraction: number }
  | { kind: "flip"; symbol: string }
  | { kind: "cancel"; symbol: string | null }
  | { kind: "exit"; which: "tp" | "sl"; symbol: string; price: number }
  | { kind: "go"; symbol: string }
  | { kind: "stop"; which: number | "all" };
export type Parsed = { ok: true; cmd: Command; text: string } | { ok: false; error: string; hint?: string };

const SIDES: Record<string, Side> = { buy: "long", long: "long", b: "long", sell: "short", short: "short", s: "short" };
const num = (s: string) => parseAmount(s);
const trim = (v: number, dp = 6) => String(Number(v.toFixed(dp)));
const money = (v: number) => "$" + (v >= 1000 ? Math.round(v).toLocaleString("en-US") : v.toFixed(v >= 10 ? 0 : 2));
const fail = (error: string, hint?: string): Parsed => ({ ok: false, error, hint });

export function parseDuration(s: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(s|m|h)$/i.exec(s);
  if (!m) return null;
  const v = Number(m[1]) * (m[2].toLowerCase() === "s" ? 1000 : m[2].toLowerCase() === "m" ? 60_000 : 3_600_000);
  return v > 0 ? v : null;
}
const durText = (ms: number) => (ms >= 3_600_000 ? trim(ms / 3_600_000, 1) + " h" : ms >= 60_000 ? trim(ms / 60_000, 1) + " min" : Math.round(ms / 1000) + " s");

function findMarket(ctx: CliCtx, token: string | undefined): CliMarket | null {
  if (!token) return null;
  const t = token.toUpperCase().replace(/-PERP$/, "");
  return ctx.markets.find((m) => m.symbol.toUpperCase() === t) || ctx.markets.find((m) => m.symbol.toUpperCase() === "K" + t) || null;
}
function tickPlaces(tick: number, fallbackDp: number): number {
  if (!(tick > 0)) return Math.max(0, fallbackDp);
  let d = 0, s = tick;
  while (d < 12 && Math.abs(Math.round(s) - s) > 1e-9) { s *= 10; d += 1; }
  return Math.max(d, Math.max(0, fallbackDp));
}

/** A price word: a number, bid / ask / mid / mark, a move from the mark (+0.5%, -1%), or bid-0.1 / ask+0.05. */
function priceOf(word: string, m: CliMarket): number | null {
  const w = word.toLowerCase();
  const base = (name: string) => (name === "bid" ? m.bid ?? null : name === "ask" ? m.ask ?? null : name === "mid" ? (m.bid && m.ask ? (m.bid + m.ask) / 2 : m.mark) : name === "mark" ? m.mark : null);
  const dp = tickPlaces(m.tick, m.dp);
  const step = (v: number) => (m.tick > 0 ? Number((Math.round(v / m.tick) * m.tick).toFixed(dp)) : v);
  if (/^(bid|ask|mid|mark)$/.test(w)) { const b = base(w); return b ? step(b) : null; }
  let x = /^(bid|ask|mid|mark)([+-]\d+(?:\.\d+)?)(%?)$/.exec(w);
  if (x) { const b = base(x[1]); if (!b) return null; const d = Number(x[2]); return step(x[3] ? b * (1 + d / 100) : b + d); }
  x = /^([+-]\d+(?:\.\d+)?)%$/.exec(w);
  if (x) return m.mark ? step(m.mark * (1 + Number(x[1]) / 100)) : null;
  const v = num(w.replace(/^\$/, ""));
  return v > 0 ? step(v) : null;
}
/** Size word: 0.5 (units) or $250 / 250usd (dollars, turned into units at `at`). */
function sizeOf(word: string, m: CliMarket, at: number | null): { size: number; usd: boolean } | null {
  const w = word.toLowerCase();
  const usd = /^\$/.test(w) || /(usd|usdc|\$)$/.test(w);
  const v = num(w.replace(/^\$/, "").replace(/(usd|usdc|\$)$/, ""));
  if (!(v > 0)) return null;
  if (!usd) return { size: Number(v.toFixed(m.lotDp)), usd: false };
  if (!at) return null;
  return { size: Number((v / at).toFixed(m.lotDp)), usd: true };
}
const rangeOf = (word: string): [number, number] | null => { const x = /^\$?(\d+(?:\.\d+)?)(?:-|\.\.|→)\$?(\d+(?:\.\d+)?)$/.exec(word); return x && Number(x[1]) > 0 && Number(x[2]) > 0 && x[1] !== x[2] ? [Number(x[1]), Number(x[2])] : null; };
const countOf = (word: string): number | null => { const x = /^x(\d+)$/i.exec(word); return x ? Number(x[1]) : null; };

export function parseCommand(input: string, ctx: CliCtx): Parsed {
  const words = input.trim().replace(/\s*@\s*/g, " @ ").split(/\s+/).filter(Boolean);
  if (!words.length) return fail("Type a command", "buy 0.5 sol · sell $250 btc @ 73500 · chase buy 2 sol · close · cancel all");
  const head = words[0].toLowerCase();
  const here = findMarket(ctx, ctx.symbol);
  const noMarket = fail("No market selected");

  // ---- plain orders and the four algos share "<side> <size> [symbol]" ----
  const algo = ["chase", "twap", "scale", "swarm"].includes(head) ? (head as "chase" | "twap" | "scale" | "swarm") : null;
  const sideWord = (algo ? words[1] : words[0])?.toLowerCase();
  if (algo || SIDES[sideWord || ""]) {
    const side = SIDES[sideWord || ""];
    if (!side) return fail(`${algo}: buy or sell?`, `${algo} buy 2 sol`);
    const rest = words.slice(algo ? 2 : 1);
    if (!rest.length) return fail("How much?", `${words.slice(0, algo ? 2 : 1).join(" ")} 0.5 sol`);
    const sizeWord = rest[0];
    const maybeSym = findMarket(ctx, rest[1]);
    const m = maybeSym || here;
    if (!m) return rest[1] && !/^[@x\d$+-]/.test(rest[1]) ? fail(`No market called ${rest[1].toUpperCase()}`) : noMarket;
    const tail = rest.slice(maybeSym ? 2 : 1);
    const name = side === "long" ? "Buy" : "Sell";

    if (!algo) {
      let price: number | null = null, post = false, ro = false;
      for (let i = 0; i < tail.length; i++) {
        const t = tail[i].toLowerCase();
        if (t === "@" || t === "at") {
          const p = tail[++i];
          if (!p) return fail("A price after @", "@ 82.5 · @ bid · @ -0.5%");
          if (/^(market|mkt)$/i.test(p)) { price = null; continue; }
          price = priceOf(p, m);
          // bid and ask are only known for the market on screen: say that, rather than pricing off something else
          if (!price) return /^(bid|ask)/i.test(p) && m.bid == null && m.ask == null ? fail(`The ${m.symbol} book is not on screen, so its ${p.toLowerCase().slice(0, 3)} is unknown here`, `go ${m.symbol.toLowerCase()} first, or use a number or -0.1%`) : fail(`Cannot read the price "${p}"`, "a number, bid, ask, mid, -0.5%, bid-0.1");
        }
        else if (t === "post" || t === "maker") post = true;
        else if (t === "ro" || t === "reduce") ro = true;
        else if (t === "market" || t === "mkt") price = null;
        else return fail(`Did not understand "${tail[i]}"`, "buy 1 sol @ 82.5 post");
      }
      const sz = sizeOf(sizeWord, m, price ?? m.mark);
      if (!sz) return fail(`Cannot read the size "${sizeWord}"`, "0.5 · $250 · 250usd");
      if (!(sz.size > 0)) return fail("That is below the smallest size for " + m.symbol);
      if (price == null && m.postOnly) return fail(m.symbol + " only takes limit orders right now", `${words[0]} ${sizeWord} ${m.symbol.toLowerCase()} @ bid`);
      if (post && price == null) return fail("Post-only needs a price", "@ bid");
      const worth = (price ?? m.mark) ? " (" + money(sz.size * (price ?? m.mark)!) + ")" : "";
      return { ok: true, cmd: { kind: "order", side, symbol: m.symbol, size: sz.size, price, post, reduceOnly: ro }, text: `${name} ${trim(sz.size)} ${m.symbol} ${price == null ? "at market" : "limit " + trim(price, m.dp)}${worth}${post ? ", post-only" : ""}${ro ? ", reduce-only" : ""}` };
    }

    const sz = sizeOf(sizeWord, m, m.mark);
    if (!sz || !(sz.size > 0)) return fail(`Cannot read the size "${sizeWord}"`, "0.5 · $250");
    const worth = m.mark ? " (" + money(sz.size * m.mark) + ")" : "";
    if (algo === "chase") {
      let maxMove: number | null = 0.01, timeoutMs = 10 * 60_000;
      for (let i = 0; i < tail.length; i++) {
        const t = tail[i].toLowerCase();
        if (t === "max") { const p = /^(\d+(?:\.\d+)?)%$/.exec(tail[++i] || ""); if (!p) return fail("max needs a percentage", "max 0.5%"); maxMove = Number(p[1]) / 100; }
        else if (t === "for") { const d = parseDuration(tail[++i] || ""); if (!d) return fail("for needs a time", "for 10m"); timeoutMs = d; }
        else if (t === "anywhere") maxMove = null;
        else return fail(`Did not understand "${tail[i]}"`, "chase buy 2 sol max 0.5% for 10m");
      }
      return { ok: true, cmd: { kind: "chase", side, symbol: m.symbol, size: sz.size, maxMove, timeoutMs }, text: `Chase: ${name.toLowerCase()} ${trim(sz.size)} ${m.symbol}${worth} as a maker at the ${side === "long" ? "bid" : "ask"}, following it${maxMove != null ? " up to " + trim(maxMove * 100, 2) + "%" : ""} for ${durText(timeoutMs)}` };
    }
    let range: [number, number] | null = null, dur: number | null = null, count: number | null = null;
    for (const t of tail) {
      const r = rangeOf(t), d = parseDuration(t), c = countOf(t);
      if (r) range = r; else if (d) dur = d; else if (c) count = c; else return fail(`Did not understand "${t}"`, algo === "twap" ? "twap sell 5 sol 30m x10" : algo === "scale" ? "scale buy 10 sol 80-82 x8" : "swarm buy 10 sol 81-82 20m x15");
    }
    if (algo === "twap") {
      if (!dur) return fail("TWAP needs a duration", "twap sell 5 sol 30m x10");
      const slices = Math.max(2, Math.min(60, count ?? 10));
      if (!(Number((sz.size / slices).toFixed(m.lotDp)) > 0)) return fail("Slices would be below the smallest size", "fewer slices or a larger size");
      return { ok: true, cmd: { kind: "twap", side, symbol: m.symbol, size: sz.size, durationMs: dur, slices }, text: `TWAP: ${name.toLowerCase()} ${trim(sz.size)} ${m.symbol}${worth} in ${slices} market slices over ${durText(dur)}` };
    }
    if (!range) return fail(`${algo} needs a price range`, algo === "scale" ? "scale buy 10 sol 80-82 x8" : "swarm buy 10 sol 81-82 20m x15");
    if (algo === "scale") {
      const n = Math.max(2, Math.min(40, count ?? 8));
      return { ok: true, cmd: { kind: "scale", side, symbol: m.symbol, size: sz.size, from: range[0], to: range[1], count: n }, text: `Scale: ${name.toLowerCase()} ${trim(sz.size)} ${m.symbol}${worth} as ${n} limit orders from ${trim(range[0], m.dp)} to ${trim(range[1], m.dp)}` };
    }
    if (!dur) return fail("Swarm needs a duration", "swarm buy 10 sol 81-82 20m x15");
    const n = Math.max(2, Math.min(60, count ?? 12));
    return { ok: true, cmd: { kind: "swarm", side, symbol: m.symbol, size: sz.size, from: range[0], to: range[1], durationMs: dur, count: n }, text: `Swarm: ${name.toLowerCase()} ${trim(sz.size)} ${m.symbol}${worth} as ${n} random-sized limit orders between ${trim(Math.min(...range), m.dp)} and ${trim(Math.max(...range), m.dp)}, placed over ${durText(dur)}` };
  }

  const symArg = findMarket(ctx, words[1]);
  if (head === "close" || head === "flat") {
    let fraction = 1, m = here;
    for (const t of words.slice(1)) { const p = /^(\d+(?:\.\d+)?)%$/.exec(t); const mk = findMarket(ctx, t); if (p) fraction = Math.min(1, Number(p[1]) / 100); else if (mk) m = mk; else return fail(`Did not understand "${t}"`, "close sol 50%"); }
    if (!m) return noMarket;
    if (!(fraction > 0)) return fail("Close how much?", "close 50%");
    return { ok: true, cmd: { kind: "close", symbol: m.symbol, fraction }, text: `Close ${fraction === 1 ? "all" : trim(fraction * 100, 1) + "%"} of your ${m.symbol} position at market` };
  }
  if (head === "flip" || head === "reverse") { const m = symArg || here; return m ? { ok: true, cmd: { kind: "flip", symbol: m.symbol }, text: `Reverse your ${m.symbol} position at market` } : noMarket; }
  if (head === "cancel" || head === "x") {
    if (words[1]?.toLowerCase() === "all") return { ok: true, cmd: { kind: "cancel", symbol: null }, text: "Cancel every resting order, in every market" };
    const m = symArg || here;
    if (words[1] && !symArg) return fail(`No market called ${words[1].toUpperCase()}`, "cancel sol · cancel all");
    return m ? { ok: true, cmd: { kind: "cancel", symbol: m.symbol }, text: `Cancel your resting ${m.symbol} orders` } : noMarket;
  }
  if (head === "tp" || head === "sl") {
    const m = here; if (!m) return noMarket;
    const p = words[1] ? priceOf(words[1], m) : null;
    if (!p) return fail(`${head} needs a price`, `${head} ${m.mark ? trim(m.mark * (head === "tp" ? 1.05 : 0.95), m.dp) : "90"}`);
    return { ok: true, cmd: { kind: "exit", which: head, symbol: m.symbol, price: p }, text: `Set the ${head === "tp" ? "take-profit" : "stop-loss"} of your ${m.symbol} position to ${trim(p, m.dp)}` };
  }
  if (head === "go" || head === "g" || head === "m") { if (!symArg) return fail(words[1] ? `No market called ${words[1].toUpperCase()}` : "Go where?", "go nvda"); return { ok: true, cmd: { kind: "go", symbol: symArg.symbol }, text: `Open ${symArg.symbol}` }; }
  if (head === "stop") {
    const w = (words[1] || "all").toLowerCase();
    if (w === "all") return { ok: true, cmd: { kind: "stop", which: "all" }, text: "Stop every running algo and cancel its working orders" };
    const n = Number(w.replace(/^#/, ""));
    return Number.isInteger(n) && n > 0 ? { ok: true, cmd: { kind: "stop", which: n }, text: `Stop algo #${n}` } : fail("Stop which algo?", "stop 1 · stop all");
  }
  // a bare ticker is "go"
  const bare = words.length === 1 ? findMarket(ctx, words[0]) : null;
  if (bare) return { ok: true, cmd: { kind: "go", symbol: bare.symbol }, text: `Open ${bare.symbol}` };
  return fail(`Unknown command "${words[0]}"`, "buy · sell · chase · twap · scale · swarm · close · flip · cancel · tp · sl · go · stop");
}
