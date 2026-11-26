/**
 * Circuit-breaker state for client POST failover.
 *
 * When the primary origin returns gateway errors (502/503/504 non-JSON) or drops connections,
 * tripping the circuit routes subsequent writes straight to the standby origin (`/__b`) for a
 * bounded cooldown window instead of stalling every order build behind a dead primary.
 */
export const FAILOVER_RETRY_STATUSES = new Set([502, 503, 504]);
export const DEFAULT_COOLDOWN_MS = 15_000;

export function isGatewayFailure(status: number, contentType: string | null): boolean {
  return FAILOVER_RETRY_STATUSES.has(status) && !(contentType || "").toLowerCase().includes("json");
}

export class FailoverCircuit {
  primaryDownUntil = 0;
  readonly cooldownMs: number;

  constructor(cooldownMs = DEFAULT_COOLDOWN_MS) {
    this.cooldownMs = cooldownMs;
  }

  isPrimaryOpen(now = Date.now()): boolean {
    return now < this.primaryDownUntil;
  }

  trip(now = Date.now()): void {
    this.primaryDownUntil = now + this.cooldownMs;
  }

  reset(): void {
    this.primaryDownUntil = 0;
  }
}
