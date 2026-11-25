/**
 * Scout's read of one market, on the server: the facts are gathered from the services this process already runs
 * (the live hub, the whale watch, the options snapshot, the headlines), the model writes the sentences, and the
 * answer is kept for two minutes a market so a board full of traders asks the model once.
 */
import "server-only";
import { fundingFacts } from "../model/read";
import { px } from "@/lib/format";
import { live } from "@/features/perps/server/live";
import { headlines, matchNews } from "@/features/asset/server/news";
import { snapshot } from "@/features/asset/server/options";
import { complete, modelConfig } from "@/features/scout/server/llm";
import { READ_SYSTEM, factLines, plainRead, readable, tidy, type MarketFacts } from "@/features/scout/model/read";
import { shared } from "@/lib/server/shared";

export interface MarketRead { symbol: string; text: string | null; by: "model" | "rules" | null; model: string | null; at: number; facts: MarketFacts | null; note?: string }

const KEEP_MS = 120_000;
const memo = shared("scoutReads", () => new Map<string, { at: number; lang: string; read: MarketRead }>());
const flying = shared("scoutReadsFlying", () => new Map<string, Promise<MarketRead>>());
const LANGS: Record<string, string> = { en: "English", ko: "Korean" };

async function gather(symbol: string): Promise<{ facts: MarketFacts; dp: number } | null> {
  const hub = live();
  await hub.ensureStats().catch(() => undefined);
  const m = hub.list().find((x) => x.symbol === symbol);
  if (!m) return null;
  const dp = m.dp ?? 2;
  const mark = m.mark ?? m.oracle ?? m.mid ?? null;
  const facts: MarketFacts = {
    symbol: m.symbol, name: m.name, mark, changePct: m.change != null ? m.change * 100 : null, volumeUsd: m.volume ?? null,
    ...fundingFacts(m.funding, m.fundingInterval),
    whaleLongUsd: null, whaleShortUsd: null, liqBelowUsd: null, liqAboveUsd: null, nearestLiq: null, callWall: null, putWall: null, gammaFlip: null, expectedMove: null, headlines: [],
  };
  const [w, opt, news] = await Promise.all([
    import("@/features/perps/server/whales").then((x) => x.whales().view(symbol)).catch(() => null),
    Promise.race([snapshot(symbol).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 4000))]),
    Promise.race([headlines().then((all) => matchNews(all, symbol, m.name || symbol)).catch(() => []), new Promise<never[]>((r) => setTimeout(() => r([]), 3000))]),
  ]);
  if (w && w.positions.length) {
    facts.whaleLongUsd = w.longUsd; facts.whaleShortUsd = w.shortUsd;
    if (mark) {
      const rows = w.positions.filter((p) => p.liq != null && p.liq > 0);
      facts.liqBelowUsd = Math.round(rows.filter((p) => (p.liq as number) < mark).reduce((s, p) => s + p.notional, 0));
      facts.liqAboveUsd = Math.round(rows.filter((p) => (p.liq as number) > mark).reduce((s, p) => s + p.notional, 0));
      const near = rows.map((p) => ({ price: p.liq as number, side: p.side as "long" | "short", awayPct: (Math.abs((p.liq as number) - mark) / mark) * 100 })).sort((a, b) => a.awayPct - b.awayPct)[0];
      if (near) facts.nearestLiq = near;
    }
  }
  if (opt && !("error" in opt)) {
    facts.callWall = opt.levels.callWall ?? null; facts.putWall = opt.levels.putWall ?? null; facts.gammaFlip = opt.levels.flip ?? null; facts.expectedMove = opt.levels.move ?? null;
  }
  facts.headlines = news.slice(0, 3).map((n) => n.title);
  return { facts, dp };
}

export async function marketRead(symbol: string, lang = "en"): Promise<MarketRead> {
  const key = symbol + ":" + lang;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.read;
  const busy = flying.get(key);
  if (busy) return busy;
  const job = (async (): Promise<MarketRead> => {
    const got = await gather(symbol);
    if (!got) return { symbol, text: null, by: null, model: null, at: Date.now(), facts: null, note: "not-listed" };
    const price = (n: number) => px(n, got.dp);
    if (!readable(got.facts)) return { symbol, text: null, by: null, model: null, at: Date.now(), facts: got.facts, note: "no-facts" };
    const cfg = modelConfig();
    const written = cfg ? tidy(await complete(READ_SYSTEM, factLines(got.facts, price, LANGS[lang] || "English"), 400, 15_000)) : "";
    const read: MarketRead = written
      ? { symbol, text: written, by: "model", model: cfg?.model || null, at: Date.now(), facts: got.facts }
      : { symbol, text: plainRead(got.facts, price, lang), by: "rules", model: null, at: Date.now(), facts: got.facts };
    // a read without the model is kept for a shorter while: the model is asked again soon
    memo.set(key, { at: written ? Date.now() : Date.now() - KEEP_MS + 20_000, lang, read });
    if (memo.size > 400) for (const k of [...memo.keys()].slice(0, 100)) memo.delete(k);
    return read;
  })().finally(() => flying.delete(key));
  flying.set(key, job);
  return job;
}
