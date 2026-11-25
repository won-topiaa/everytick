/**
 * What everytick is made of and what leans on what (tested). The ops engine's checks (./checks.ts) say what is
 * wrong; this says why: when the node stops, the stream, the holder index and the live liquidity go quiet with it,
 * and five alerts are one incident whose cause is the node. Each incident names its cause, what follows from it,
 * and what traders lose meanwhile — the knowledge a person who built the system carries, kept where the watchdog
 * can use it at 4 a.m.
 */
import type { Check } from "./checks.ts";

export interface Part {
  id: string;
  name: string;
  /** the parts this one cannot work without */
  needs: string[];
  /** the checks that judge it */
  checks: string[];
  /** what a trader loses while it is down */
  loses: string;
  /** someone else's service: we wait, we do not restart it */
  theirs?: boolean;
  /** the systemd unit a restart would touch, when a restart is the fix */
  unit?: string;
  /** a new release can cause this part to break */
  app?: boolean;
}

export const PARTS: Part[] = [
  // memory running out takes the processes with it; a filling disk is its own incident until it is actually full
  { id: "host", name: "This machine's memory", needs: [], checks: ["host.memory"], loses: "Every process on this machine, if it runs out" },
  { id: "disk", name: "This machine's disk", needs: [], checks: ["host.disk"], loses: "Nothing yet; writes start failing when it is full" },
  { id: "node", name: "Our Solana node", needs: ["host"], checks: ["node.health"], loses: "The fastest reads and sends (trading moves to public RPC lanes by itself)" },
  { id: "stream", name: "The node's live stream", needs: ["node"], checks: ["node.stream"], loses: "Live token trades, the newest candles, wallet alerts (filled from history meanwhile)", unit: "everytick-worker" },
  { id: "holders", name: "The holder index", needs: ["stream"], checks: ["holders.index"], loses: "Every-holder lists, the bubble map's ties, live liquidity events and rug alerts", unit: "et-holders" },
  { id: "rpc", name: "RPC lanes", needs: [], checks: ["rpc.any"], loses: "Every read from the chain and every order" },
  { id: "phoenix", name: "Phoenix's data API", needs: [], checks: ["phoenix.api"], loses: "Perps prices and books (orders still go on chain)", theirs: true },
  { id: "sender", name: "Helius Sender", needs: [], checks: ["orders.send"], loses: "The staked send lane (orders still land through the other lanes)", theirs: true },
  { id: "jupiter", name: "Jupiter's APIs", needs: [], checks: ["jupiter.budget"], loses: "Fresh token lists and swap quotes", theirs: true },
  { id: "web", name: "The web process", needs: ["host"], checks: ["web.process", "web.loop"], loses: "Every page and every perps order", unit: "everytick", app: true },
  { id: "perps", name: "Perps market data", needs: ["web", "phoenix", "rpc"], checks: ["perps.markets"], loses: "Perps markets on every board", unit: "everytick", app: true },
  { id: "relay", name: "The order relay", needs: ["web", "rpc"], checks: ["orders.relay"], loses: "Phoenix orders cannot be prepared", unit: "everytick", app: true },
  { id: "maker", name: "The market-making service", needs: ["web"], checks: ["maker.process"], loses: "Market making (paper unless switched live)", unit: "everytick-maker", app: true },
  { id: "worker", name: "The token process", needs: ["host"], checks: ["worker.process"], loses: "Token lists, swaps, token charts", unit: "everytick-worker", app: true },
  { id: "tokens", name: "The token list", needs: ["worker", "jupiter"], checks: ["tokens.fresh"], loses: "New tokens and fresh prices in lists", unit: "everytick-worker", app: true },
  { id: "options", name: "Options levels", needs: ["web"], checks: ["info.options"], loses: "BTC/ETH/SOL options levels on charts", app: true },
  { id: "releases", name: "The release calendar", needs: ["worker"], checks: ["info.releases"], loses: "CPI/jobs/Fed marks and 'in 30 min' notes", unit: "everytick-worker", app: true },
  { id: "whales", name: "Whale positions", needs: ["web", "rpc", "phoenix"], checks: ["info.whales"], loses: "Whale alerts and liquidation levels", unit: "everytick", app: true },
  { id: "news", name: "Headlines", needs: ["web"], checks: ["info.news"], loses: "Fresh headlines", app: true },
  { id: "alpha", name: "The closed alpha", needs: ["web"], checks: ["alpha.gate", "alpha.mail"], loses: "The lock on trading, or invite mails", app: true },
  { id: "cdn", name: "The site through the CDN", needs: ["web"], checks: ["cdn.public"], loses: "The whole site, for every visitor" },
  { id: "peer", name: "The standby origin", needs: [], checks: ["peer.origin"], loses: "Nothing yet; if this host fails, visitors would land on it" },
  { id: "tls", name: "The TLS certificate", needs: [], checks: ["tls.cert"], loses: "The site, once it expires" },
];

const BY = new Map(PARTS.map((p) => [p.id, p]));
const OF = new Map(PARTS.flatMap((p) => p.checks.map((c) => [c, p.id] as [string, string])));
export const partOf = (checkId: string) => OF.get(checkId) ?? null;

/** every part this one leans on, nearest first */
export function ancestors(id: string): string[] {
  const out: string[] = [], seen = new Set<string>([id]), q = [...(BY.get(id)?.needs || [])];
  while (q.length) { const x = q.shift()!; if (seen.has(x)) continue; seen.add(x); out.push(x); q.push(...(BY.get(x)?.needs || [])); }
  return out;
}
/** every part that leans on this one */
export function dependents(id: string): string[] { return PARTS.filter((p) => ancestors(p.id).includes(id)).map((p) => p.id); }

export interface Incident {
  /** the part that is the cause */
  cause: string;
  name: string;
  status: "fail" | "warn";
  /** the cause's own checks that are not ok */
  checks: Check[];
  /** parts not ok only because of the cause */
  follows: { part: string; checks: Check[] }[];
  loses: string[];
  theirs: boolean;
  first: string;
  undo?: string;
  text: string;
}

/**
 * Failing and warning checks, grouped into incidents: a part that is not ok is a symptom when a part it leans on
 * is not ok too; the deepest such part is the cause. A warning alone is an incident to watch, not to act on.
 */
export function diagnose(checks: Check[]): Incident[] {
  const bad = new Map<string, Check[]>();
  for (const c of checks) {
    if (c.status !== "fail" && c.status !== "warn") continue;
    const p = partOf(c.id) || "host";
    bad.set(p, [...(bad.get(p) || []), c]);
  }
  // a part can cause others' trouble when it is failing (a warning is a worry, not an outage), or, for someone
  // else's service, when it is not ok at all (their API "warn" is them being down)
  const down = (p: string) => !!bad.get(p)?.some((c) => c.status === "fail") || (!!BY.get(p)?.theirs && bad.has(p));
  // the cause of a part: its deepest ancestor that is down
  const rootOf = (id: string): string => {
    const up = ancestors(id).filter(down);
    const roots = up.filter((a) => !ancestors(a).some(down));
    return roots[0] ?? id;
  };
  const groups = new Map<string, string[]>();
  for (const p of bad.keys()) { const r = rootOf(p); groups.set(r, [...(groups.get(r) || []), p]); }
  const out: Incident[] = [];
  for (const [cause, parts] of groups) {
    const part = BY.get(cause)!, own = bad.get(cause) || [];
    const follows = parts.filter((p) => p !== cause).map((p) => ({ part: p, checks: bad.get(p)! }));
    const all = [own, ...follows.map((f) => f.checks)].flat();
    const status = all.some((c) => c.status === "fail") ? "fail" : "warn";
    const lead = own.find((c) => c.status === "fail") || own[0];
    const loses = [part.loses, ...follows.map((f) => BY.get(f.part)!.loses)];
    const text = `${part.name}: ${lead.says}` + (follows.length ? ` Because of it: ${follows.map((f) => BY.get(f.part)!.name.toLowerCase()).join(", ")}.` : "") + (part.theirs ? " Theirs, not ours: we wait." : "");
    out.push({ cause, name: part.name, status, checks: own, follows, loses, theirs: !!part.theirs, first: lead.first, undo: lead.undo, text });
  }
  return out.sort((a, b) => (a.status === b.status ? b.follows.length - a.follows.length : a.status === "fail" ? -1 : 1));
}

export const partById = (id: string) => BY.get(id) ?? null;
