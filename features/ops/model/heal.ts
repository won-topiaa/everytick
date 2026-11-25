/**
 * What the watchdog may do about an incident by itself (tested). Safe repairs are done, risky ones are told:
 *   - a restart of our own process (web, worker, maker, holder index), once per 30 minutes and four times a day
 *     per process, after the incident has lasted two minutes;
 *   - when a restart did not fix an app part and a release went live in the hours before: back to the previous
 *     release (once in six hours; the owner can turn this off with AUTO_ROLLBACK=0);
 *   - never: the Solana node, deleting anything, settings, someone else's service. Those are told, with the first
 *     step and the undo of the change suspected.
 * The watchdog (deploy/everytick-watch.sh) carries out only "restart" of the units below and "rollback", and
 * writes each into the change ledger, so the next reading knows what was already tried.
 */
import { partById, type Incident } from "./graph.ts";
import { ago, type Change } from "./changes.ts";

export const RESTARTABLE = ["everytick", "everytick-worker", "everytick-maker", "et-holders"] as const;
export type Action =
  | { do: "restart"; unit: (typeof RESTARTABLE)[number]; cause: string; why: string }
  | { do: "rollback"; cause: string; why: string }
  | { do: "tell"; cause: string; why: string };

export interface HealInput {
  now: number;
  incidents: (Incident & { since: number; suspect: Change | null })[];
  /** the watchdog's own repairs, from the ledger */
  repairs: Change[];
  /** another release is kept to go back to */
  canRollback: boolean;
  autoRollback: boolean;
}

const MIN = 60_000;
const unitOf = (r: Change) => /^restart (\S+)/.exec(r.what)?.[1] ?? null;

export function plan(x: HealInput): Action[] {
  const out: Action[] = [];
  const done = new Set<string>();
  for (const inc of x.incidents) {
    if (inc.status !== "fail") continue;
    const lasted = x.now - inc.since, part = partById(inc.cause);
    if (lasted < 2 * MIN) continue;
    const blame = inc.suspect ? ` Suspect: ${inc.suspect.what} (${ago(inc.since - inc.suspect.at)}).` + (inc.suspect.undo ? ` Undo: ${inc.suspect.undo}` : "") : "";
    if (inc.theirs) { out.push({ do: "tell", cause: inc.cause, why: `${inc.name} is someone else's service; nothing to restart on our side.` }); continue; }
    const unit = part?.unit;
    if (!unit || !(RESTARTABLE as readonly string[]).includes(unit)) {
      const why = inc.cause === "node" ? "Restarting the Solana node takes ~15 minutes and is the owner's call." : inc.cause === "host" || inc.cause === "disk" ? "Nothing is stopped or deleted without the owner." : "No safe repair to do by itself.";
      out.push({ do: "tell", cause: inc.cause, why: why + " First: " + inc.first + blame });
      continue;
    }
    if (done.has(unit)) continue;
    const mine = x.repairs.filter((r) => unitOf(r) === unit);
    const recent = mine.filter((r) => x.now - r.at < 30 * MIN), today = mine.filter((r) => x.now - r.at < 24 * 60 * MIN);
    const rolledBack = x.repairs.some((r) => /^rollback/.test(r.what) && x.now - r.at < 6 * 60 * MIN);
    if (recent.length) {
      if (part?.app && inc.suspect?.kind === "release" && x.autoRollback && x.canRollback && !rolledBack) {
        out.push({ do: "rollback", cause: inc.cause, why: `${inc.name} is still down after a restart ${ago(x.now - recent[0].at).replace(" before", " ago")}, and it began ${ago(inc.since - inc.suspect.at)} after ${inc.suspect.what}. Going back to the previous release.` });
        done.add("everytick"); done.add("everytick-worker");
      } else out.push({ do: "tell", cause: inc.cause, why: `A restart of ${unit} did not fix it.` + (rolledBack ? " A rollback was already tried in the last 6 hours." : "") + " First: " + inc.first + blame });
      done.add(unit);
      continue;
    }
    if (today.length >= 4) { out.push({ do: "tell", cause: inc.cause, why: `${unit} was restarted ${today.length} times today; not again by itself. First: ${inc.first}${blame}` }); done.add(unit); continue; }
    out.push({ do: "restart", unit: unit as (typeof RESTARTABLE)[number], cause: inc.cause, why: `${inc.name} has been down ${Math.round(lasted / MIN)} min.` });
    done.add(unit);
  }
  return out;
}
