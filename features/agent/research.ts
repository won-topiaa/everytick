import type { DeskAction } from "./tasks";
import type { Solved, IntentProgress } from "../intent/IntentCard";
import type { Report } from "../similarity/search";
import type { Input } from "../similarity/model";

export type MatchResult = Report & { parameters: Input; snapshot: string };
export function evidenceOf(r: MatchResult, rank = 0) {
  return {
    snapshot: r.snapshot, parameters: r.parameters, through: r.query_end, source: r.coverage[0]?.source || "",
    bars: r.coverage[0]?.bars || 0, stats: r.summary_stats,
    selected: Math.max(0, Math.min(rank, r.matches.length - 1)),
    cases: r.matches.map(m => ({ symbol: m.symbol, end: m.end_time, score: m.score, outcomes: m.outcomes })),
  };
}
export type Evidence = ReturnType<typeof evidenceOf>;
export const transferEvent = "et-study-matches";
export type Transfer = { id: string; evidence: Evidence };
export const pct = (v: number) => (v > 0 ? "+" : "") + v.toFixed(2) + "%";
export const dateUTC = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ");

export function evidenceContext(e: Evidence) {
  const p = e.parameters, match = e.cases[e.selected];
  const stats = Object.entries(e.stats).map(([h,s]) =>
    h+" bars: "+s.up_count+"/"+s.sample_count+" rose, mean "+pct(s.avg_return_pct)+", median "+pct(s.median_return_pct)+", mean close drawdown "+pct(s.avg_close_drawdown_pct));
  return [p.symbol+" "+p.timeframe+", "+p.window_size+" bars, "+e.source,
    "Selected historical case "+(match ? match.symbol+" "+dateUTC(match.end)+" UTC, fit "+match.score.toFixed(2)+", subsequent moves "+Object.entries(match.outcomes).map(([h,v])=>h+" bars "+pct(v.return_pct)).join(", ") : "none"), ...stats].join(". ");
}

export type Task = "matches" | "brief" | "ask" | "explain" | "source" | "decision" | "plan";
export interface Turn { id: string; task: Task; rank?:number; question: string; command?:string; input?:string; source?:string; observedAt?:number; action?:DeskAction; applied?:boolean; solved?:Solved; progress?:IntentProgress; answer?: string; error?: string }
export interface Study { id: string; market: string; frame: Input["timeframe"]; title: string; created: number; evidence?: Evidence; turns: Turn[] }
const memory = new Map<string, Study>();
const prefix = (scope: string) => "et-research-v1/"+scope+"/";
const changed = "et-research-saved";
export function studyScope(board: string, block: string, wallet: string | null) {
  return [board, block, wallet || "guest"].map(encodeURIComponent).join("/");
}
export function readStudies(scope: string): Study[] {
  const start = prefix(scope), rows = new Map<string,Study>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(start)) continue;
      try {
        const row = JSON.parse(localStorage.getItem(key) || "null");
        if (row?.id && key === start+row.id && Array.isArray(row.turns)) rows.set(key,row);
      } catch { /* ignore an unreadable study */ }
    }
  } catch { /* storage unavailable */ }
  for (const [key,row] of memory) if (key.startsWith(start)) rows.set(key,row);
  return [...rows.values()].sort((a,b) => b.created-a.created);
}
export function watchStudies(scope: string, refresh: () => void) {
  const same = (e: Event) => { if ((e as CustomEvent).detail === scope) refresh(); };
  const other = (e: StorageEvent) => { if (!e.key || e.key.startsWith(prefix(scope))) refresh(); };
  window.addEventListener(changed,same); window.addEventListener("storage",other);
  return () => { window.removeEventListener(changed,same); window.removeEventListener("storage",other); };
}
export function writeStudy(scope: string, row: Study) {
  const key = prefix(scope)+row.id;
  try { localStorage.setItem(key,JSON.stringify(row)); memory.delete(key); }
  catch { memory.set(key,row); }
  window.dispatchEvent(new CustomEvent(changed,{detail:scope}));
}
export function updateStudy(scope: string, id: string, update: (s: Study) => Study) {
  const row = readStudies(scope).find(s => s.id === id);
  if (row) writeStudy(scope,update(row));
}
