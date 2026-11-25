/**
 * What changed on this host, and which change an incident most likely came from (tested). Most outages follow a
 * change; the hard part is knowing which one and how to take it back. The host keeps a ledger
 * (/var/lib/everytick/changes.jsonl: releases, binaries, settings, the watchdog's own repairs) and the engine also
 * reads the files themselves (when the live release, a binary or a settings file last moved), so a change nobody
 * wrote down is still seen. For each incident: the newest change before it that touches the broken part, and the
 * one command that undoes it.
 */

export type ChangeKind = "release" | "binary" | "settings" | "node" | "web-server" | "service" | "repair";
export interface Change {
  at: number;
  kind: ChangeKind;
  what: string;
  /** the parts this change can break */
  touches: string[];
  undo?: string;
  /** "ledger" (written down when made) or "files" (seen from the files themselves) */
  from: "ledger" | "files";
}

/** the parts each kind of change can break, when the ledger line does not say */
export const TOUCHES: Record<ChangeKind, string[]> = {
  release: ["web", "perps", "relay", "maker", "worker", "tokens", "options", "releases", "whales", "news", "alpha", "cdn"],
  binary: ["holders"],
  settings: ["web", "perps", "relay", "worker", "tokens", "rpc", "alpha", "maker"],
  node: ["node", "stream", "holders"],
  "web-server": ["cdn", "web", "tls"],
  service: ["web", "worker", "maker", "holders"],
  repair: [],
};

/** One ledger line (JSON) → a change; anything malformed is skipped. */
export function readLine(line: string): Change | null {
  try {
    const j = JSON.parse(line) as Partial<Change> & { at?: number | string };
    const at = typeof j.at === "string" ? Date.parse(j.at) : Number(j.at);
    if (!Number.isFinite(at) || !j.kind || !(j.kind in TOUCHES) || !j.what) return null;
    return { at, kind: j.kind, what: String(j.what).slice(0, 300), touches: Array.isArray(j.touches) && j.touches.length ? j.touches.map(String) : TOUCHES[j.kind], undo: j.undo ? String(j.undo).slice(0, 300) : undefined, from: "ledger" };
  } catch { return null; }
}

/**
 * Ledger and file readings together, newest first. A file reading the ledger already explains is dropped: the
 * same kind written down within 10 minutes, or a service file or the nginx site rewritten within 15 minutes of a
 * release — every deploy installs both again (deploy/install-terminal.sh), and listing them as changes of their
 * own made each release look like four (seen on the first reading after release 20261116052715).
 */
export function merge(ledger: Change[], files: Change[]): Change[] {
  const releases = [...ledger, ...files].filter((c) => c.kind === "release");
  const kept = files.filter((f) => !ledger.some((l) => l.kind === f.kind && Math.abs(l.at - f.at) < 10 * 60_000)
    && !((f.kind === "service" || f.kind === "web-server") && releases.some((r) => Math.abs(r.at - f.at) < 15 * 60_000)));
  return [...ledger, ...kept].sort((a, b) => b.at - a.at);
}

const HOUR = 3_600_000;
/**
 * The change an incident most likely came from: the newest one made before the incident began (or within a
 * minute after: the switch itself), at most 6 hours before, that touches a part of the incident (its cause or what
 * follows from it). Repairs by the watchdog are never suspects.
 */
export function suspect(parts: string[], since: number, changes: Change[], within = 6 * HOUR): Change | null {
  const near = new Set(parts);
  return changes.filter((c) => c.kind !== "repair" && c.at <= since + 60_000 && c.at >= since - within && c.touches.some((t) => near.has(t))).sort((a, b) => b.at - a.at)[0] ?? null;
}

export function ago(ms: number): string {
  const m = Math.round(ms / 60_000);
  return m < 1 ? "just before" : m < 90 ? `${m} min before` : `${(ms / HOUR).toFixed(1)} h before`;
}
