type InvalidBody = { ok: false; status: 400 | 413 };
type Body<T> = { ok: true; value: T } | InvalidBody;

/** Enforce the byte budget even for streamed bodies without a Content-Length. */
export async function readTextBody(req: Request, maxBytes: number): Promise<Body<string>> {
  const length = req.headers.get("content-length");
  if (length !== null && Number(length) > maxBytes) return { ok: false, status: 413 };
  if (!req.body) return { ok: true, value: "" };
  const reader = req.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        return { ok: false, status: 413 };
      }
      parts.push(decoder.decode(chunk.value, { stream: true }));
    }
    parts.push(decoder.decode());
    return { ok: true, value: parts.join("") };
  } catch {
    void reader.cancel().catch(() => {});
    return { ok: false, status: 400 };
  } finally {
    reader.releaseLock();
  }
}

export async function readObjectBody<T extends object>(req: Request, maxBytes: number): Promise<Body<T>> {
  const raw = await readTextBody(req, maxBytes);
  if (!raw.ok) return raw;
  try {
    const value = JSON.parse(raw.value);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) return { ok: true, value };
  } catch { /* Malformed JSON has the same response as an invalid root. */ }
  return { ok: false, status: 400 };
}
