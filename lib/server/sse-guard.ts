/**
 * Per-IP concurrent SSE connection limiter.
 * Prevents a single IP from opening hundreds of streaming tabs or exhausting Yellowstone filter caps.
 */
const g = globalThis as unknown as { __etSseActiveByIp?: Map<string, number> };
const active = (g.__etSseActiveByIp ??= new Map<string, number>());

export function acquireSseSlot(bucket: string, ip: string, maxPerIp: number): (() => void) | null {
  const key = `${bucket}:${ip}`;
  const cur = active.get(key) || 0;
  if (cur >= maxPerIp) return null;
  active.set(key, cur + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const now = (active.get(key) || 1) - 1;
    if (now <= 0) active.delete(key);
    else active.set(key, now);
  };
}

export function sseSlotStats() {
  let total = 0;
  for (const v of active.values()) total += v;
  return { keys: active.size, total };
}
