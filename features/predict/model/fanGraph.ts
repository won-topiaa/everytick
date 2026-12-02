/**
 * Pure deterministic Fan-Graph Discovery, Safe Stream Embed Parser, and Multi-Position Risk Engine
 * for the Live Multi-Game Prediction Watch-Party Command Center.
 */
import type { DeskEvent } from "./crossvenue.ts";
import type { Holding } from "./predict.ts";

const STOP = new Set([
  "will", "the", "a", "an", "in", "on", "of", "to", "by", "be", "for", "at", "vs", "v",
  "win", "game", "match", "over", "under", "2025", "2026", "2027", "who", "what", "next",
]);

function keyWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP.has(w));
}

export interface FanRecommendation {
  event: DeskEvent;
  reason: string;
  score: number;
}

/**
 * Connects open prediction positions + currently watched live games to the most relevant
 * new markets (same team, same league, same category, or live right now).
 */
export function recommendForFan(
  allEvents: DeskEvent[],
  watchedKeys: Set<string>,
  holdings: Holding[],
  limit = 8,
): FanRecommendation[] {
  const watchedEvents = allEvents.filter((e) => watchedKeys.has(e.provider + ":" + e.id));
  const leagues = new Set<string>();
  const cats = new Set<string>();
  const holdingTerms = new Set<string>();
  const watchedTerms = new Set<string>();

  for (const h of holdings) {
    for (const w of keyWords(h.title)) holdingTerms.add(w);
  }
  for (const ev of watchedEvents) {
    if (ev.league) leagues.add(ev.league.toLowerCase());
    if (ev.category) cats.add(ev.category.toLowerCase());
    for (const w of keyWords(ev.title)) watchedTerms.add(w);
    for (const m of ev.markets) {
      if (m.team?.name) {
        for (const w of keyWords(m.team.name)) watchedTerms.add(w);
      }
    }
  }

  const out: FanRecommendation[] = [];
  for (const ev of allEvents) {
    const key = ev.provider + ":" + ev.id;
    if (watchedKeys.has(key)) continue;
    const words = keyWords(ev.title + " " + ev.markets.map((m) => m.team?.name || m.title).join(" "));
    let score = 0;
    let reason = "";

    const hitHolding = words.find((w) => holdingTerms.has(w));
    if (hitHolding) {
      score += 50;
      reason = `Matches your position · ${hitHolding.toUpperCase()}`;
    }

    const hitWatched = words.find((w) => watchedTerms.has(w));
    if (hitWatched) {
      score += 35;
      if (!reason) reason = `Connected to ${hitWatched.toUpperCase()}`;
    }

    if (ev.league && leagues.has(ev.league.toLowerCase())) {
      score += 28;
      if (!reason) reason = `Same league · ${ev.league}`;
    }

    if (ev.live) {
      score += 22;
      if (!reason) reason = `Live now · ${ev.league || ev.category || "Match"}`;
    }

    if (ev.category && cats.has(ev.category.toLowerCase())) {
      score += 10;
      if (!reason) reason = `More in ${ev.category}`;
    }

    if (score === 0) {
      score = ev.volume24h > 0 ? Math.min(9, Math.log10(ev.volume24h + 1)) : 1;
      reason = ev.league ? `Trending · ${ev.league}` : "Trending now";
    } else {
      score += Math.min(8, Math.log10((ev.volume24h || ev.volume || 1) + 1));
    }

    out.push({ event: ev, reason, score });
  }

  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

/**
 * Safely parses a user-supplied YouTube Live or Twitch broadcast URL into a trusted embed iframe URL.
 * Rejects every other host/scheme to guarantee zero XSS or unsafe iframe injection.
 */
export function parseEmbedUrl(raw: string, host = "everytick.xyz"): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(s.startsWith("http") ? s : "https://" + s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const h = u.hostname.toLowerCase().replace(/^www\./, "");

    if (h === "youtube.com" || h === "m.youtube.com") {
      let id = u.searchParams.get("v");
      if (!id && u.pathname.startsWith("/live/")) id = u.pathname.split("/")[2] || null;
      if (!id && u.pathname.startsWith("/embed/")) id = u.pathname.split("/")[2] || null;
      if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) {
        return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1`;
      }
      return null;
    }
    if (h === "youtu.be") {
      const id = u.pathname.replace(/^\//, "").split("/")[0];
      if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) {
        return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1`;
      }
      return null;
    }
    if (h === "twitch.tv") {
      const ch = u.pathname.replace(/^\//, "").split("/")[0];
      if (ch && /^[A-Za-z0-9_]{3,25}$/.test(ch)) {
        return `https://player.twitch.tv/?channel=${encodeURIComponent(ch)}&parent=${encodeURIComponent(host)}&muted=true`;
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

export interface OpenRiskSummary {
  count: number;
  atRiskUsd: number;
  valueUsd: number;
  maxPayoutUsd: number;
  pnlUsd: number;
  pnlPct: number;
  claimableCount: number;
}

export function summarizeOpenRisk(holdings: Holding[]): OpenRiskSummary {
  let atRiskUsd = 0;
  let valueUsd = 0;
  let maxPayoutUsd = 0;
  let pnlUsd = 0;
  let claimableCount = 0;

  for (const h of holdings) {
    const cost = h.contracts * h.avg;
    atRiskUsd += cost;
    valueUsd += h.claimable ? h.payout : h.value;
    maxPayoutUsd += h.payout;
    pnlUsd += h.pnl;
    if (h.claimable) claimableCount += 1;
  }
  const pnlPct = atRiskUsd > 0 ? (pnlUsd / atRiskUsd) * 100 : 0;
  return {
    count: holdings.length,
    atRiskUsd,
    valueUsd,
    maxPayoutUsd,
    pnlUsd,
    pnlPct,
    claimableCount,
  };
}
