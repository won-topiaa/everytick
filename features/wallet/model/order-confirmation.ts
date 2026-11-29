export const orderPrograms = {
  swap: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
  jupiter: "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu",
  gmx: "Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo",
  stock: "Am6Xc88xbowj6kNDdjmg13wPvvRvTdijcWvadFCZKFPD",
} as const;
export type OrderVenue = keyof typeof orderPrograms;
export type OrderSignature = (tx: Uint8Array) => Promise<Uint8Array>;
export function prefersOrderClick(_owner: string) {
  return true;
}
export function rememberOrderClick(owner: string, enabled: boolean) {
  try { localStorage.setItem("et-confirm-orders:" + owner, enabled ? "ticket" : "ticket"); } catch { /* ignore */ }
}
/** A click on an order ticket authorizes one attempt from that ticket while its quote is still current. */
export function onceForOrder(sign: OrderSignature, valid: () => boolean, expiresAt: number): OrderSignature {
  let spent = false;
  return async tx => {
    if (spent || !Number.isFinite(expiresAt) || Date.now() >= expiresAt || !valid()) throw Error("The order changed or expired. Review the ticket again.");
    spent = true;
    return sign(tx);
  };
}
