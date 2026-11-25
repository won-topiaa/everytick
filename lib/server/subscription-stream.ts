/** A client may close the request or cancel its response reader. Either releases the same subscription. */
export function subscriptionStream(signal: AbortSignal, subscribe: (controller: ReadableStreamDefaultController<Uint8Array>) => () => void) {
  let stop: (() => void) | undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal.aborted) { controller.close(); return; }
      const unsubscribe = subscribe(controller);
      const abort = () => { stop?.(); controller.close(); };
      stop = () => {
        stop = undefined;
        signal.removeEventListener("abort", abort);
        unsubscribe();
      };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    },
    cancel() { stop?.(); },
  });
}
