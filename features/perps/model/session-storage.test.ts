import test from "node:test";
import assert from "node:assert/strict";
import { encodeSessionForStorage, readStoredSession } from "./session-storage.ts";

test("v2 device-masked session envelope roundtrips cleanly for et-node Auto TP/SL arming", () => {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    key(i: number) { return Array.from(store.keys())[i] ?? null; },
    getItem(k: string) { return store.get(k) ?? null; },
    setItem(k: string, v: string) { store.set(k, v); },
    removeItem(k: string) { store.delete(k); },
  };
  const owner = "Owner11111111111111111111111111111111111111";
  const secret = Array.from({ length: 64 }, (_, i) => (i * 7 + 13) & 0xff);
  const exp = Date.now() + 7 * 24 * 3600 * 1000;
  const encoded = encodeSessionForStorage({ owner, pub: "SessPub1111111111111111111111111111111111", secret, exp, armed: true });
  const parsed = JSON.parse(encoded);
  assert.equal(parsed.v, 2);
  assert.equal(parsed.secret, undefined);
  store.set("et-session-v1:" + owner, encoded);

  const decoded = readStoredSession(owner);
  assert.ok(decoded);
  assert.equal(decoded.armed, true);
  assert.equal(decoded.pub, "SessPub1111111111111111111111111111111111");
  assert.deepEqual(decoded.secret, secret);
});
