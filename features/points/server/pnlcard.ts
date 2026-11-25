/**
 * Verified PnL cards. The numbers on a card are never taken from the browser: the server reads the trader's
 * position from the exchange, computes the result against the live mark, and signs that snapshot. The share
 * link carries the snapshot and its signature — not the wallet address — and the image is only drawn when
 * the signature checks out, so a card cannot be edited or invented.
 */
import "server-only";
import { createHmac, timingSafeEqual } from "crypto";

export interface PnlSnap {
  y: string;            // market symbol
  d: "l" | "s";         // long / short
  e: number;            // entry price
  m: number;            // mark when shared
  p: number;            // result in percent (ROE for isolated, price move for cross)
  k: "roe" | "move";
  x: number | null;     // leverage at entry (isolated only)
  t: number;            // unix seconds when signed
  b?: string;           // X handle of the sharer, if linked
}

function key(): Buffer | null {
  const s = process.env.CARD_SECRET || process.env.MAKER_SECRET;
  return s ? createHmac("sha256", "everytick-pnl-card").update(s).digest() : null;
}
const b64u = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

export function signSnap(snap: PnlSnap): { d: string; s: string } | null {
  const k = key();
  if (!k) return null;
  const d = b64u(Buffer.from(JSON.stringify(snap)));
  return { d, s: b64u(createHmac("sha256", k).update(d).digest().subarray(0, 16)) };
}
export function readSnap(d: string | null | undefined, s: string | null | undefined): PnlSnap | null {
  const k = key();
  if (!k || !d || !s || d.length > 600 || s.length > 40) return null;
  const want = createHmac("sha256", k).update(d).digest().subarray(0, 16);
  let got: Buffer;
  try { got = unb64u(s); } catch { return null; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const j = JSON.parse(unb64u(d).toString("utf8")) as PnlSnap;
    if (typeof j.y !== "string" || !/^[A-Z0-9]{1,12}$/.test(j.y) || (j.d !== "l" && j.d !== "s")) return null;
    if (![j.e, j.m, j.p, j.t].every((v) => typeof v === "number" && Number.isFinite(v))) return null;
    return j;
  } catch { return null; }
}
