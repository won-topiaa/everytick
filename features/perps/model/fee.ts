/** Taker fills pay the builder fee. A resting order does not. */
export function takesLiquidity(orderType: string, tif: string) {
  return orderType === "market" || orderType === "stop" || orderType === "trailing" || tif === "ioc";
}

export function everytickFeeUsd(notional: number | null, feeBps: number | null, takes: boolean) {
  if (!takes || feeBps == null || !(feeBps > 0) || notional == null || !(notional > 0)) return 0;
  return (notional * feeBps) / 10_000;
}

/** Round trip: this order's venue fee, a taker exit, and the builder fee on each taker fill. */
export function breakevenPrice(price: number, side: "long" | "short", entryVenue: number, exitVenue: number, entryBuilder: number, exitBuilder: number) {
  const total = entryVenue + exitVenue + entryBuilder + exitBuilder;
  return side === "long" ? price * (1 + total) : price * (1 - total);
}
