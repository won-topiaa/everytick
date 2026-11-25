interface Bucket { tokens: number; at: number; fullAt: number }

/** Keep active limits intact when the process runs out of slots for new callers. */
export class TokenBuckets {
  private readonly entries = new Map<string, Bucket>();
  private nextSweep = 0;

  private readonly capacity: number;

  constructor(capacity: number) { this.capacity = capacity; }

  take(key: string, cost: number, rate: number, burst: number, now: number): boolean {
    if (![cost, rate, burst].every(n => Number.isFinite(n) && n > 0) || cost > burst) return false;
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.capacity && now >= this.nextSweep) {
        this.nextSweep = now + 1000;
        for (const [id, bucket] of this.entries) {
          if (now >= bucket.fullAt) this.entries.delete(id);
        }
      }
      if (this.entries.size >= this.capacity) return false;
      entry = { tokens: burst, at: now, fullAt: now };
      this.entries.set(key, entry);
    }
    const elapsed = Math.max(0, now - entry.at);
    entry.tokens = Math.min(burst, entry.tokens + elapsed * rate / 1000);
    const accepted = entry.tokens >= cost;
    if (accepted) entry.tokens -= cost;
    entry.at = Math.max(now, entry.at);
    entry.fullAt = entry.at + Math.ceil((burst - entry.tokens) * 1000 / rate);
    return accepted;
  }
}
