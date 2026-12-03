import test from "node:test";
import assert from "node:assert/strict";
import { EgressState, laneCandidates, filterBoundIps, parseEgressIps } from "./egress.ts";

test("parseEgressIps filters invalid values and deduplicates", () => {
  assert.deepEqual(
    parseEgressIps("172.31.23.223, 172.31.26.217, bad-ip, 172.31.23.223, 172.31.30.24"),
    ["172.31.23.223", "172.31.26.217", "172.31.30.24"],
  );
  assert.deepEqual(parseEgressIps(""), []);
  assert.deepEqual(parseEgressIps(undefined), []);
});

test("laneCandidates isolates bg onto primary and rotates trade across clean EIPs first", () => {
  const ips = ["172.31.23.223", "172.31.26.217", "172.31.30.24"];
  assert.deepEqual(laneCandidates("bg", ips, 0), [""]);
  assert.deepEqual(laneCandidates("bg", ips, 2), [""]);
  assert.deepEqual(laneCandidates("trade", ips, 0), ["172.31.23.223", "172.31.26.217", "172.31.30.24", ""]);
  assert.deepEqual(laneCandidates("trade", ips, 1), ["172.31.26.217", "172.31.30.24", "172.31.23.223", ""]);
});

test("EgressState rests only the rate-limited (host, ip) and fails over cleanly", () => {
  const st = new EgressState();
  const ips = ["172.31.23.223", "172.31.26.217", "172.31.30.24"];
  const t0 = 100_000;
  st.mark429("lite-api.jup.ag", "172.31.23.223", t0, 5);
  assert.equal(st.isResting("lite-api.jup.ag", "172.31.23.223", t0 + 1000), true);
  assert.equal(st.isResting("lite-api.jup.ag", "172.31.26.217", t0 + 1000), false);
  assert.equal(st.isResting("perp-api.phoenix.trade", "172.31.23.223", t0 + 1000), false);
  const order = st.pickOrder("lite-api.jup.ag", "trade", ips, t0 + 1000);
  assert.equal(order.includes("172.31.23.223"), false);
  assert.equal(order[0], "172.31.26.217");
  assert.equal(st.isResting("lite-api.jup.ag", "172.31.23.223", t0 + 5001), false);
});

test("filterBoundIps strips detached ENI addresses to prevent EADDRNOTAVAIL", () => {
  const configured = ["172.31.23.223", "172.31.26.217", "172.31.25.230"];
  const local = new Set(["127.0.0.1", "172.31.25.230"]);
  assert.deepEqual(filterBoundIps(configured, local), ["172.31.25.230"]);
  assert.deepEqual(filterBoundIps(["172.31.23.223"], local), []);
});
