/** A stream reconnect may arrive while the smaller outage poll is still reading.
 * Keep the oldest pending reconnect window; a poll must never consume it. */
export class TapeGapRecovery {
  busy = false;
  pendingSince: number | null = null;
  nextAttempt = 0;
  failures = 0;
  request(since: number) {
    this.pendingSince = Math.min(this.pendingSince ?? since,since);
    this.nextAttempt = 0;
  }
  async run(now: number, pollSince: number | null, read: (since: number, full: boolean) => Promise<boolean>) {
    if (this.busy) return;
    const full = this.pendingSince !== null && now>=this.nextAttempt;
    const since = full ? this.pendingSince : pollSince;
    if (since === null) return;
    if (full) this.pendingSince = null;
    this.busy = true;
    let complete = false;
    try {
      complete = await read(since,full);
    } finally {
      this.busy = false;
      if (full && !complete) {
        const queued = this.pendingSince !== null;
        this.request(since);
        this.failures++;
        if (!queued) this.nextAttempt = Date.now()+Math.min(300_000,5000*2**Math.min(this.failures-1,6));
      } else if (full) { this.failures=0; }
    }
  }
}
