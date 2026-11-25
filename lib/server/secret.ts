import { timingSafeEqual } from "node:crypto";

export function matchesSecret(value: string | null, secret: string): boolean {
  if (!value || !secret) return false;
  const supplied = Buffer.from(value);
  const expected = Buffer.from(secret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
