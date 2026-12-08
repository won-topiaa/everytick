import { matchesSecret } from "./secret.ts";

/**
 * Diagnostics (RPC nodes, memory, routes, error text) are for this machine and the operators only.
 * nginx always sets X-Forwarded-For (CloudFront's viewer address, or its own peer), so a request with no
 * forwarded address, or one forwarded from this machine, came over the loopback. Anyone else needs the
 * operator key (x-ops-key = OPS_KEY, or the alpha secret).
 */
export function internalRequest(req: Request): boolean {
  const from = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().replace(/^::ffff:/, "");
  if (!from || from === "127.0.0.1" || from === "::1") return true;
  const key = (process.env.OPS_KEY || process.env.ALPHA_SECRET || "").trim();
  return key.length >= 32 && matchesSecret(req.headers.get("x-ops-key"), key);
}

/** The operator key for asking another origin's diagnostics, when one is configured. */
export function opsKeyHeader(): Record<string, string> {
  const key = (process.env.OPS_KEY || process.env.ALPHA_SECRET || "").trim();
  return key.length >= 32 ? { "x-ops-key": key } : {};
}
