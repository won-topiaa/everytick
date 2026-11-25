import { test } from "node:test";
import assert from "node:assert/strict";
import { sendable, USDC } from "./legs.ts";
import type { Plan } from "./solve.ts";

const base = { leverage: 1, costUsd: 0, riskUsd: 0, liqDistance: null, apy: null, notes: [], score: 0 };
const spot = { SOL: "So11111111111111111111111111111111111111112" };

test("xSOL with SOL: two legs built together, nothing on a ticket", () => {
  const p: Plan = { ...base, id: "xsol", title: "", legs: [{ kind: "xsol", usd: 454.545 }, { kind: "swap", to: "SOL", usd: 545.455 }] };
  const s = sendable(p, { pay: "USDC", xsolId: "XSOL", spot });
  assert.equal(s.refused, null); assert.equal(s.ticket, null);
  assert.deepEqual(s.atomic[0], { kind: "earn", id: "leg0", lend: { kind: "hylo", id: "XSOL", action: "deposit", amount: 454.55 }, what: "Buy xSOL with $454.55" });
  assert.deepEqual(s.atomic[1], { kind: "swap", id: "leg1", from: USDC, to: spot.SOL, amount: "545455000", slippageBps: 50, what: "Buy SOL with $545.46" });
});

test("delta-neutral: the spot is built, the Phoenix short goes to the ticket", () => {
  const p: Plan = { ...base, id: "neutral:Phoenix", title: "", legs: [{ kind: "swap", to: "SOL", usd: 400 }, { kind: "perp", venue: "Phoenix", symbol: "SOL", side: "short", leverage: 2, marginUsd: 200, stopPct: null }] };
  const s = sendable(p, { pay: "USDC", xsolId: null, spot });
  assert.equal(s.atomic.length, 1);
  assert.deepEqual(s.ticket, { symbol: "SOL", side: "short", leverage: 2, marginUsd: 200, stopPct: null });
});

test("a deposit names its Earn kind and id; SOL budgets and unknown places are said, not guessed", () => {
  const p: Plan = { ...base, id: "y", title: "", legs: [{ kind: "supply", id: "reserve:abc", name: "USDC supply", venue: "Kamino", usd: 1000 }] };
  assert.deepEqual(sendable(p, { pay: "USDC", xsolId: null, spot }).atomic[0], { kind: "earn", id: "leg0", lend: { kind: "reserve", id: "abc", action: "deposit", amount: 1000 }, what: "Put $1,000 in USDC supply (Kamino)" });
  assert.match(sendable(p, { pay: "SOL", xsolId: null, spot }).refused!, /SOL price/);
  assert.match(sendable({ ...p, legs: [{ kind: "supply", id: "odd:1", name: "x", venue: "y", usd: 1 }] }, { pay: "USDC", xsolId: null, spot }).refused!, /cannot be deposited/);
});

test("paid in SOL: the SOL the deposits need is sold first, in its own step, with a margin; SOL bought with SOL is skipped", () => {
  const p: Plan = { ...base, id: "xsol", title: "", legs: [{ kind: "xsol", usd: 400 }, { kind: "swap", to: "SOL", usd: 600 }] };
  const s = sendable(p, { pay: "SOL", xsolId: "XSOL", spot, solUsd: 100 });
  assert.equal(s.refused, null);
  assert.deepEqual(s.pre.map((a) => a.id), ["fund"]);
  assert.deepEqual(s.atomic.map((a) => a.id), ["leg0"]);
  assert.equal(s.pre[0].kind === "swap" && s.pre[0].amount, String(Math.floor(4.04 * 1e9)));
  assert.match(s.note!, /left over/);
});

test("a Jupiter perp leg goes to Jupiter's ticket; with a stop it is refused", () => {
  const leg = { kind: "perp" as const, venue: "Jupiter Perps", symbol: "SOL", side: "long" as const, leverage: 3, marginUsd: 500, stopPct: null };
  const p = { id: "perp:Jupiter Perps", title: "t", legs: [leg], leverage: 3, costUsd: 0, riskUsd: 0, liqDistance: 0.3, apy: null, notes: [], score: 0 };
  const s = sendable(p, { pay: "USDC", xsolId: null, spot: {} });
  assert.deepEqual(s.ticket, { symbol: "SOL", side: "long", leverage: 3, marginUsd: 500, stopPct: null, venue: "jupiter" });
  assert.match(sendable({ ...p, legs: [{ ...leg, stopPct: 3 }] }, { pay: "USDC", xsolId: null, spot: {} }).refused!, /not built from a plan/);
});
