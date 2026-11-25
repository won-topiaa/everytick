import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, summary, type Snapshot } from "./checks.ts";

const now = 1_800_000_000_000;
const good: Snapshot = {
  at: now, primary: true, release: "20261115202136",
  host: { memAvailGb: 120, memTotalGb: 247, diskFreePct: 79, agaveRssGb: 133, load1: 9, cores: 32 },
  web: { ok: true, markets: 109, lag: { max: 40 }, checks: { markets: { ok: true }, relay: { ok: true }, rpc: { ok: true }, phoenix: { ok: true } },
    node: { rpc: [{ ok: true, local: true }, { ok: true, local: false }], local: { ok: true }, geyser: { connected: true }, tape: { connected: true, watched: 3, gaps: { lastBeat: now - 400 } } },
    send: { sender: 50, senderErr: 1 }, jupiter: { paused: false } },
  worker: { ok: true, lag: { max: 200 }, registry: { tokens: 116_000, pulseAgeMs: 2000 }, geyser: { connected: true } },
  holders: { ready: true, connected: true, lines: 340_000_000 },
  publicPing: { ok: true, ms: 300 },
  alpha: { gate: true, mailKey: true, queued: 0, failed: 0 },
  info: { optionsAgeS: 20, releasesRead: true, releasesUpcoming: 6, releasesAgeS: 300, whalesAgeS: 5, whalesTracked: 890, newsAgeS: 7200 },
};

test("a healthy system: every check ok", () => {
  const cs = evaluate(good);
  assert.deepEqual(cs.filter((c) => c.status !== "ok").map((c) => c.id), []);
  assert.equal(summary(cs).text, "all good");
});

test("the node down: named, with what to do; trading's fallback said", () => {
  const s: Snapshot = structuredClone(good);
  s.web!.node!.local = { ok: false };
  s.web!.node!.tape!.gaps!.lastBeat = now - 90_000;
  s.holders = null;
  const cs = evaluate(s), f = cs.filter((c) => c.status === "fail").map((c) => c.id);
  assert.deepEqual(f, ["node.health", "node.stream", "holders.index"]);
  assert.match(cs.find((c) => c.id === "node.health")!.says, /public RPC/);
  assert.match(cs.find((c) => c.id === "node.stream")!.says, /silent 90 s/);
  assert.equal(summary(cs).ok, false);
});

test("the standby has no node: those checks are not run there", () => {
  const s: Snapshot = { ...structuredClone(good), primary: false, holders: null };
  const ids = evaluate(s).map((c) => c.id);
  assert.ok(!ids.includes("node.health") && !ids.includes("holders.index"));
});

test("a broken release: the web process gone points at the rollback", () => {
  const s: Snapshot = { ...structuredClone(good), web: null, publicPing: { ok: false, ms: 0 } };
  const cs = evaluate(s);
  assert.equal(cs.find((c) => c.id === "web.process")!.status, "fail");
  assert.ok(!cs.some((c) => c.id === "perps.markets"));
  assert.match(cs.find((c) => c.id === "cdn.public")!.undo || "", /previous folder/);
});

test("memory, disk and the alpha", () => {
  const s: Snapshot = structuredClone(good);
  s.host.memAvailGb = 15; /* of 247 */ s.host.diskFreePct = 15; s.alpha = { gate: false, mailKey: true, queued: 2, failed: 1 };
  const by = Object.fromEntries(evaluate(s).map((c) => [c.id, c.status]));
  assert.equal(by["host.memory"], "fail"); assert.equal(by["host.disk"], "warn"); assert.equal(by["alpha.gate"], "warn"); assert.equal(by["alpha.mail"], "warn");
});

test("memory is judged by share: a 4 GB standby with 1.5 GB free is fine", () => {
  const s: Snapshot = { ...structuredClone(good), primary: false, holders: null };
  s.host.memTotalGb = 3.8; s.host.memAvailGb = 1.5;
  assert.equal(evaluate(s).find((c) => c.id === "host.memory")!.status, "ok");
});

test("information that stopped moving is named", () => {
  const s: Snapshot = structuredClone(good);
  s.info = { optionsAgeS: 900, releasesRead: true, releasesUpcoming: 0, releasesAgeS: 300, whalesAgeS: null, whalesTracked: null, newsAgeS: 200_000 };
  const by = Object.fromEntries(evaluate(s).map((c) => [c.id, c.status]));
  assert.deepEqual([by["info.options"], by["info.releases"], by["info.whales"], by["info.news"]], ["fail", "warn", "fail", "warn"]);
});

test("nobody watching a token: the tapes rest, the launch stream says the node streams", () => {
  const s: Snapshot = structuredClone(good);
  s.web!.node!.tape = { connected: false, watched: 0, gaps: { lastBeat: 0 } };
  assert.equal(evaluate(s).find((c) => c.id === "node.stream")!.status, "ok");
  s.worker!.geyser = { connected: false };
  assert.equal(evaluate(s).find((c) => c.id === "node.stream")!.status, "fail");
});

test("markets empty, the maker silent, the standby not ready, the certificate near its end", () => {
  const s: Snapshot = { ...structuredClone(good), maker: null, peer: { ok: false, markets: 109, relay: false }, tlsDays: 5 };
  s.web!.markets = 0;
  const by = Object.fromEntries(evaluate(s).map((c) => [c.id, c]));
  assert.equal(by["web.process"].status, "ok"); assert.equal(by["perps.markets"].status, "fail");
  assert.equal(by["maker.process"].status, "fail"); assert.match(by["peer.origin"].says, /relay fails/); assert.equal(by["tls.cert"].status, "fail");
});
