import assert from "node:assert/strict";
import test from "node:test";
import { closeAllSseStreams, resetSseMetricsForTests, sseMetrics, sseStream, subscriptionStream } from "./subscription-stream.ts";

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

test("sseStream drops backpressured frames and conflates latest state until consumer drains", async () => {
  resetSseMetricsForTests();
  const request = new AbortController();
  let senderRef: Parameters<Parameters<typeof sseStream>[1]>[0] | null = null;
  let stops = 0;
  const stream = sseStream(
    request.signal,
    (sender) => {
      senderRef = sender;
      return () => { stops++; };
    },
    { highWaterMarkBytes: 1024, maxStallMs: 10_000, maxConsecutiveDrops: 50, drainIntervalMs: 25 },
  );

  const s = senderRef!;
  assert.ok(s);
  // Fill the 1024-byte buffer with one chunk so desiredSize drops to 0.
  const first = new Uint8Array(1024).fill(65);
  assert.equal(s.send(first, { droppable: true, conflateKey: "book" }), true);

  // Subsequent updates while unread are dropped (desiredSize <= 0), keeping only the latest conflated frame.
  const stale = new TextEncoder().encode("data: stale\n\n");
  const latest = new TextEncoder().encode("data: latest\n\n");
  assert.equal(s.send(stale, { droppable: true, conflateKey: "book" }), false);
  assert.equal(s.send(latest, { droppable: true, conflateKey: "book" }), false);
  assert.equal(s.drops, 2);
  assert.equal(sseMetrics().backpressureDrops, 2);

  // Consumer drains first chunk -> conflated latest frame flushes cleanly (stale is never sent).
  const reader = stream.getReader();
  const r1 = await reader.read();
  assert.equal(r1.value?.byteLength, 1024);

  // Wait for drain flush or trigger a new frame
  const r2 = await reader.read();
  assert.equal(new TextDecoder().decode(r2.value), "data: latest\n\n");
  assert.ok(sseMetrics().conflatedFlushes >= 1);

  request.abort();
  await reader.read();
  assert.equal(stops, 1);
  assert.equal(sseMetrics().activeStreams, 0);
});

test("sseStream evicts a permanently stalled slow client and unsubscribes once", async () => {
  resetSseMetricsForTests();
  const request = new AbortController();
  let senderRef: Parameters<Parameters<typeof sseStream>[1]>[0] | null = null;
  let stops = 0;
  const stream = sseStream(
    request.signal,
    (sender) => {
      senderRef = sender;
      return () => { stops++; };
    },
    { highWaterMarkBytes: 1024, maxStallMs: 5000, maxConsecutiveDrops: 4, drainIntervalMs: 50 },
  );

  const s = senderRef!;
  assert.equal(s.send(new Uint8Array(1024), { droppable: true }), true);
  // Never read from stream; after 4 consecutive drops the slow client is evicted.
  for (let i = 0; i < 4; i++) assert.equal(s.send(new Uint8Array(64), { droppable: true }), false);
  assert.equal(s.closed, true);
  assert.equal(stops, 1);
  assert.equal(sseMetrics().slowClientDisconnects, 1);
  assert.equal(sseMetrics().activeStreams, 0);

  // Draining what was already queued ends cleanly with done: true.
  const reader = stream.getReader();
  await reader.read();
  assert.equal((await reader.read()).done, true);
});


test("closeAllSseStreams cleanly closes open streams and unsubscribes on shutdown", async () => {
  resetSseMetricsForTests();
  const ac = new AbortController();
  let unsubCount = 0;
  const stream = sseStream(ac.signal, () => () => { unsubCount += 1; });
  const reader = stream.getReader();
  assert.equal(sseMetrics().activeStreams, 1);
  const closed = closeAllSseStreams();
  assert.equal(closed, 1);
  assert.equal(unsubCount, 1);
  assert.equal(sseMetrics().activeStreams, 0);
  const next = await reader.read();
  assert.equal(next.done, true);
});
