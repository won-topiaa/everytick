import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, type Snapshot } from "./checks.ts";
import { diagnose, partOf, PARTS } from "./graph.ts";
import { merge, readLine, suspect, type Change } from "./changes.ts";
import { plan } from "./heal.ts";

const now = 1_800_000_000_000, MIN = 60_000;
const good: Snapshot = {
  at: now, primary: true, release: "20261116045029",
  host: { memAvailGb: 120, memTotalGb: 247, diskFreePct: 79, agaveRssGb: 133, load1: 9, cores: 32 },
  web: { ok: true, markets: 109, lag: { max: 40 }, checks: { markets: { ok: true }, relay: { ok: true }, rpc: { ok: true }, phoenix: { ok: true } },
    node: { rpc: [{ ok: true, local: true }, { ok: true, local: false }], local: { ok: true }, geyser: { connected: true }, tape: { connected: true, watched: 3, gaps: { lastBeat: now - 400 } } },
    send: { sender: 50, senderErr: 1 }, jupiter: { paused: false } },
  worker: { ok: true, lag: { max: 200 }, registry: { tokens: 116_000, pulseAgeMs: 2000 }, geyser: { connected: true } },
  holders: { ready: true, connected: true, lines: 340_000_000 },
  publicPing: { ok: true, ms: 300 }, alpha: { gate: true, mailKey: true, queued: 0, failed: 0 },
  maker: { ok: true }, peer: { ok: true, markets: 109, relay: true }, tlsDays: 60,
  info: { optionsAgeS: 20, releasesRead: true, releasesUpcoming: 6, releasesAgeS: 300, whalesAgeS: 5, whalesTracked: 890, newsAgeS: 7200 },
};

test("every check the engine can say belongs to a part of the map", () => {
  const s: Snapshot = { ...structuredClone(good), web: null, worker: null, holders: null, maker: null, peer: null, tlsDays: null };
  const ids = new Set([...evaluate(good), ...evaluate(s)].map((c) => c.id));
  for (const id of ids) assert.ok(partOf(id), id + " has no part");
  for (const p of PARTS) for (const n of p.needs) assert.ok(PARTS.some((q) => q.id === n), p.id + " needs unknown " + n);
});

test("the node down: one incident, the node, with the stream and holder index following from it", () => {
  const s: Snapshot = structuredClone(good);
  s.web!.node!.local = { ok: false }; s.web!.node!.tape!.gaps!.lastBeat = now - 90_000; s.holders = { ready: true, connected: false };
  const inc = diagnose(evaluate(s));
  assert.equal(inc.length, 1);
  assert.equal(inc[0].cause, "node");
  assert.deepEqual(inc[0].follows.map((f) => f.part).sort(), ["holders", "stream"]);
  assert.match(inc[0].text, /^Our Solana node: .*Because of it: the node's live stream, the holder index\./);
});

test("Phoenix's API down empties the markets: the cause is theirs, the markets follow", () => {
  const s: Snapshot = structuredClone(good);
  s.web!.checks!.phoenix = { ok: false, note: "api 503" }; s.web!.markets = 0;
  const inc = diagnose(evaluate(s));
  assert.deepEqual(inc.map((i) => [i.cause, i.status, i.theirs]), [["phoenix", "fail", true]]);
});

test("the web process gone: pages, markets, relay and the CDN are one incident", () => {
  const s: Snapshot = { ...structuredClone(good), web: null, publicPing: { ok: false, ms: 0 } };
  const inc = diagnose(evaluate(s));
  assert.equal(inc[0].cause, "web"); assert.ok(inc[0].follows.some((f) => f.part === "cdn"));
});

const release = (at: number): Change => ({ at, kind: "release", what: "release 20261116045029 went live (was 20261115220442)", touches: ["web", "perps", "relay", "worker", "tokens", "cdn"], undo: "/opt/everytick/bin/everytick-rollback", from: "ledger" });

test("the change ledger: lines read, files merged, the suspect is the newest change that touches the part", () => {
  assert.equal(readLine("not json"), null);
  const l = readLine(JSON.stringify({ at: now - 30 * MIN, kind: "binary", what: "et-holders 89bd1c75", undo: "cp /opt/et-holders/et-holders.prev …" }))!;
  assert.deepEqual(l.touches, ["holders"]);
  const files: Change[] = [{ at: now - 31 * MIN, kind: "binary", what: "/opt/et-holders/et-holders changed", touches: ["holders"], from: "files" }, { at: now - 3 * 60 * MIN, kind: "settings", what: "terminal.env changed", touches: ["web", "relay", "rpc"], from: "files" }];
  const all = merge([l, release(now - 20 * MIN)], files);
  assert.equal(all.length, 3);
  assert.equal(suspect(["holders"], now - 10 * MIN, all)!.kind, "binary");
  assert.equal(suspect(["relay"], now - 10 * MIN, all)!.kind, "release");
  assert.equal(suspect(["node", "stream"], now - 10 * MIN, all), null);
  assert.equal(suspect(["relay"], now - 25 * MIN, all)!.kind, "settings");
});

const worker = () => { const s: Snapshot = { ...structuredClone(good), worker: null }; return diagnose(evaluate(s)); };
test("healing: a part down two minutes is restarted; again within 30 minutes after a release, back to the previous one", () => {
  const inc = worker().map((i) => ({ ...i, since: now - 3 * MIN, suspect: release(now - 15 * MIN) }));
  assert.deepEqual(plan({ now, incidents: inc.map((i) => ({ ...i, since: now - MIN })), repairs: [], canRollback: true, autoRollback: true }), []);
  const first = plan({ now, incidents: inc, repairs: [], canRollback: true, autoRollback: true });
  assert.deepEqual(first.map((a) => [a.do, "unit" in a ? a.unit : ""]), [["restart", "everytick-worker"]]);
  const restarted: Change = { at: now - 5 * MIN, kind: "repair", what: "restart everytick-worker", touches: [], from: "ledger" };
  const second = plan({ now, incidents: inc, repairs: [restarted], canRollback: true, autoRollback: true });
  assert.equal(second[0].do, "rollback"); assert.match(second[0].why, /still down after a restart 5 min ago/);
  const off = plan({ now, incidents: inc, repairs: [restarted], canRollback: true, autoRollback: false });
  assert.equal(off[0].do, "tell"); assert.match(off[0].why, /did not fix it.*Undo: \/opt\/everytick\/bin\/everytick-rollback/);
  const rolled: Change = { at: now - 60 * MIN, kind: "repair", what: "rollback to 20261115220442", touches: [], from: "ledger" };
  assert.equal(plan({ now, incidents: inc, repairs: [restarted, rolled], canRollback: true, autoRollback: true })[0].do, "tell");
});

test("healing never touches the node or someone else's service, and stops after four restarts a day", () => {
  const s: Snapshot = structuredClone(good); s.web!.node!.local = { ok: false }; s.web!.checks!.phoenix = { ok: false }; s.web!.markets = 0;
  const inc = diagnose(evaluate(s)).map((i) => ({ ...i, since: now - 10 * MIN, suspect: null }));
  const acts = plan({ now, incidents: inc, repairs: [], canRollback: true, autoRollback: true });
  assert.ok(acts.every((a) => a.do === "tell"));
  assert.ok(acts.some((a) => /owner's call/.test(a.why)));
  const many: Change[] = [1, 2, 3, 4].map((h) => ({ at: now - h * 60 * MIN, kind: "repair", what: "restart everytick-worker", touches: [], from: "ledger" }));
  assert.equal(plan({ now, incidents: worker().map((i) => ({ ...i, since: now - 5 * MIN, suspect: null })), repairs: many, canRollback: true, autoRollback: true })[0].do, "tell");
});

test("a filling disk is its own incident; low memory takes the processes with it", () => {
  const s: Snapshot = { ...structuredClone(good), worker: null }; s.host.diskFreePct = 8;
  assert.deepEqual(diagnose(evaluate(s)).map((i) => i.cause).sort(), ["disk", "worker"]);
  s.host.memAvailGb = 10;
  const inc = diagnose(evaluate(s));
  assert.deepEqual(inc.map((i) => i.cause).sort(), ["disk", "host"]);
  assert.ok(inc.find((i) => i.cause === "host")!.follows.some((f) => f.part === "worker"));
});

test("memory merely low is a worry, not the cause of a worker that is down", () => {
  const s: Snapshot = { ...structuredClone(good), worker: null }; s.host.memAvailGb = 30; /* 12%: warn */
  assert.deepEqual(diagnose(evaluate(s)).map((i) => [i.cause, i.status]).sort(), [["host", "warn"], ["worker", "fail"]]);
});

test("a deploy is one change: the service files and the nginx site it rewrites are folded into the release", () => {
  const files: Change[] = [{ at: now - 2 * MIN, kind: "service", what: "the everytick service file was changed", touches: [], from: "files" }, { at: now - 2 * MIN, kind: "web-server", what: "the nginx site was changed", touches: [], from: "files" }, { at: now - 3 * 60 * MIN, kind: "web-server", what: "the nginx site was changed", touches: [], from: "files" }];
  const all = merge([release(now - MIN)], files);
  assert.deepEqual(all.map((c) => c.kind), ["release", "web-server"]);
});
