import test from "node:test";
import assert from "node:assert/strict";
import { FailoverCircuit, isGatewayFailure } from "./failover.ts";

test("isGatewayFailure matches non-JSON 502/503/504 only", () => {
  assert.equal(isGatewayFailure(502, "text/html"), true);
  assert.equal(isGatewayFailure(503, null), true);
  assert.equal(isGatewayFailure(504, "text/plain"), true);
  assert.equal(isGatewayFailure(503, "application/json; charset=utf-8"), false);
  assert.equal(isGatewayFailure(500, "text/html"), false);
  assert.equal(isGatewayFailure(200, "text/html"), false);
});

test("FailoverCircuit opens on trip and half-opens after cooldown", () => {
  const c = new FailoverCircuit(15_000);
  assert.equal(c.isPrimaryOpen(1_000), false);
  c.trip(1_000);
  assert.equal(c.isPrimaryOpen(1_000), true);
  assert.equal(c.isPrimaryOpen(15_999), true);
  assert.equal(c.isPrimaryOpen(16_000), false);
  c.trip(20_000);
  c.reset();
  assert.equal(c.isPrimaryOpen(20_001), false);
});
