import "server-only";
import { TokenBuckets } from "./token-buckets";

const buckets = new TokenBuckets(10_000);
function positive(value: string | undefined, fallback: number) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** The origin's proxy supplies the client address. Count trusted proxy hops from the right. */
export function clientIp(req: Request) {
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map(ip => ip.trim()).filter(Boolean);
  const trusted = Math.max(1, Math.floor(positive(process.env.TRUSTED_PROXIES, 1)));
  return hops[Math.max(0, hops.length - trusted)] || req.headers.get("x-real-ip")?.trim() || "local";
}

export function allow(ip: string, cost = 1, rate = positive(process.env.RPC_RATE_PER_SEC, 20), burst = positive(process.env.RPC_BURST, 60)) {
  return buckets.take(ip, cost, rate, burst, Date.now());
}
