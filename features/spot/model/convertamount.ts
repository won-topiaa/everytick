import { fromUnits, toUnits } from "../../wallet/model/send.ts";

export type Units = { decimals: number; multiplier: number };

/** SPL multipliers may use scientific notation. Keep typed amounts out of floating-point arithmetic. */
function ratio(multiplier: number): [bigint, bigint] {
  const [base, exponent] = String(multiplier).split("e");
  const [whole, fraction = ""] = base.split(".");
  const places = fraction.length - Number(exponent || 0);
  const n = BigInt(whole + fraction);
  return places >= 0 ? [n, 10n ** BigInt(places)] : [n * 10n ** BigInt(-places), 1n];
}

export function rawPayment(text: string, unit: Units): bigint | null {
  const typed = toUnits(text, unit.decimals);
  if (!typed) return null;
  const [n, d] = ratio(unit.multiplier);
  const raw = typed * d / n;
  return raw > 0n && raw <= 18446744073709551615n ? raw : null;
}

export function displayAmount(raw: bigint, unit: Units): string {
  const [n, d] = ratio(unit.multiplier);
  return fromUnits(raw * n / d, unit.decimals);
}
