import { test } from "node:test";
import assert from "node:assert/strict";
import { ALPHA_SEATS, alphaStatus, cleanEmail, cleanHandle, emailKey, seatsLeft } from "./alpha.ts";

test("an address is cleaned or refused", () => {
  assert.equal(cleanEmail("  Trader@Example.COM "), "trader@example.com");
  for (const bad of ["", "a@b", "no at.com", "a@@b.com", "a..b@x.com", ".a@x.com", "a.@x.com", "a@-x.com", "a@x.c om", 42, null, "x".repeat(70) + "@x.com"]) assert.equal(cleanEmail(bad), null, String(bad));
});

test("aliases of one mailbox count as one person", () => {
  assert.equal(emailKey("a.b.c+alpha@gmail.com"), "abc@gmail.com");
  assert.equal(emailKey("abc@googlemail.com"), "abc@gmail.com");
  assert.equal(emailKey("first.last+x@proton.me"), "first.last@proton.me");     // dots only mean nothing at Gmail
  assert.notEqual(emailKey("a@x.com"), emailKey("a@y.com"));
});

test("seats go to the first to confirm; everyone after waits in order", () => {
  assert.deepEqual(alphaStatus(null), { state: "unconfirmed", seat: null, queue: null });
  assert.deepEqual(alphaStatus(1), { state: "tester", seat: 1, queue: null });
  assert.deepEqual(alphaStatus(ALPHA_SEATS), { state: "tester", seat: 200, queue: null });
  assert.deepEqual(alphaStatus(ALPHA_SEATS + 1), { state: "waiting", seat: 201, queue: 1 });
  assert.equal(seatsLeft(0), 200); assert.equal(seatsLeft(63), 137); assert.equal(seatsLeft(900), 0);
});

test("an X handle is read however it is typed", () => {
  assert.equal(cleanHandle("@sol_trader"), "sol_trader");
  assert.equal(cleanHandle("https://x.com/sol_trader/"), "sol_trader");
  assert.equal(cleanHandle("twitter.com/sol_trader"), null);
  assert.equal(cleanHandle("way_too_long_for_a_handle"), null);
  assert.equal(cleanHandle("bad handle"), null);
});

import { cleanCode, makeCode, showCode } from "./alpha.ts";
test("invite codes: made from the safe alphabet, read back however they are typed", () => {
  const c = makeCode(new Uint8Array([0, 1, 2, 31, 30, 29, 200, 255]));
  assert.equal(c.length, 8);
  assert.equal(cleanCode(showCode(c)), c);
  assert.equal(cleanCode(" et-" + c.slice(0, 4).toLowerCase() + " " + c.slice(4) + " "), c);
  assert.equal(cleanCode("ET-1L0O-ABCD"), "1100ABCD");
  assert.equal(cleanCode("ET-ABC"), null);
  assert.equal(cleanCode(42), null);
});
