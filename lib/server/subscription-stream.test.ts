import assert from "node:assert/strict";
import test from "node:test";
import { subscriptionStream } from "./subscription-stream.ts";

for (const action of ["abort", "cancel"]) {
  test("release a stream once on " + action, async () => {
    let stops = 0;
    const request = new AbortController();
    const stream = subscriptionStream(request.signal, ctl => {
      ctl.enqueue(Uint8Array.of(42));
      return () => { stops++; };
    });
    const reader = stream.getReader();
    assert.deepEqual((await reader.read()).value, Uint8Array.of(42));
    if (action === "abort") request.abort(); else await reader.cancel();
    assert.equal((await reader.read()).done, true);
    request.abort();
    await reader.cancel();
    assert.equal(stops, 1);
  });
}
test("a disconnected request never subscribes", async () => {
  const stream = subscriptionStream(AbortSignal.abort(), () => assert.fail("subscribed"));
  assert.equal((await stream.getReader().read()).done, true);
});
