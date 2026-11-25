// Shared, deterministic publication contract. No transaction or spending authority.
export type StrategyDocument = {
  creator: string; nonce: string; version: number; previousVersionHash: string | null;
  catalogRevision: string; name: string; description: string;
  legs: { instrument: string; weightBps: number }[];
  cashWeightBps: number; creatorFeeBps: number; issuedAt: number; expiresAt: number;
};
export type StrategyPublication = { strategyId: string; versionHash: string; document: StrategyDocument; signature: string };
export type StrategyList = { schema: "xtxc.strategies/v1"; catalogRevision: string; revision: string;
  compositionInstruments: string[]; publicationEnabled: boolean; total: number; nextOffset: number | null; strategies: StrategyPublication[] };
export type StrategyDetail = { schema: "xtxc.strategy/v1"; publication: StrategyPublication; latestVersionHash: string };
export type StrategyChallenge = { schema: "xtxc.strategy-challenge/v1"; strategyId: string; versionHash: string; message: string; document: StrategyDocument };
export type StrategyPreview = { schema: "xtxc.strategy-preview/v1"; strategyId: string; versionHash: string;
  currentCatalogRevision: string; inputAsset: "USDC"; inputAtoms: string; cashAtoms: string;
  legs: { instrument: string; weightBps: number; inputAtoms: string; status: number; quote: Record<string, unknown> }[];
  sharedPools: string[]; atomic: false; submitAllowed: false };
export type StrategyResponse = StrategyList | StrategyDetail | StrategyChallenge | StrategyPreview;
const HASH = /^[a-f0-9]{64}$/;
const ID = /^stks_[a-f0-9]{64}$/;
const UINT = /^(0|[1-9][0-9]{0,16})$/;
export function strategySameOrigin(request: Request, configured?: string): boolean {
  const header = request.headers.get("origin");
  if (!header) return true; // SDK requests still require the creator signature.
  try {
    const actual = new URL(header), expected = new URL(configured ?? request.url);
    if (actual.origin !== header || actual.username || actual.password) return false;
    if (actual.origin === expected.origin) return true;
    // Next normalizes 127.0.0.1 to localhost in its internal Request URL.
    // No wildcard host or forwarded-header trust; only this local preview alias.
    const local = new Set(["localhost", "127.0.0.1"]);
    return !configured && local.has(actual.hostname) && local.has(expected.hostname)
      && actual.protocol === "http:" && expected.protocol === "http:" && actual.port === expected.port;
  } catch { return false; }
}
function fail(): never { throw new Error("Check the ETF composition and try again."); }
function object(v: unknown): Record<string, unknown> { if (!v || typeof v !== "object" || Array.isArray(v)) fail(); return v as Record<string, unknown>; }
function str(v: unknown, p: RegExp): string { if (typeof v !== "string" || !p.test(v)) fail(); return v; }
function integer(v: unknown, low: number, high: number): number { if (typeof v !== "number" || !Number.isSafeInteger(v) || v < low || v > high) fail(); return v; }
function exact(v: Record<string, unknown>, fields: string[]) { if (Object.keys(v).some((k) => !fields.includes(k))) fail(); }
function text(v: unknown, max: number, empty = false): string {
  if (typeof v !== "string" || (!empty && !v.length) || v.trim() !== v || new TextEncoder().encode(v).length > max || /[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(v)) fail(); return v;
}
export function parseStrategyDocument(value: unknown): StrategyDocument {
  const v = object(value);
  exact(v, ["creator", "nonce", "version", "previousVersionHash", "catalogRevision", "name", "description", "legs", "cashWeightBps", "creatorFeeBps", "issuedAt", "expiresAt"]);
  if (!Array.isArray(v.legs) || v.legs.length < 2 || v.legs.length > 16) fail();
  const legs = v.legs.map((entry) => { const l = object(entry); exact(l, ["instrument", "weightBps"]); return {
    instrument: str(l.instrument, /^[A-Z][A-Z0-9.]{0,31}$/), weightBps: integer(l.weightBps, 1, 10000),
  }; });
  const d: StrategyDocument = { creator: str(v.creator, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/), nonce: str(v.nonce, /^(?!0{32}$)[a-f0-9]{32}$/),
    version: integer(v.version, 1, 1000), previousVersionHash: v.previousVersionHash === null ? null : str(v.previousVersionHash, HASH),
    catalogRevision: str(v.catalogRevision, /^(?!0{64}$)[a-f0-9]{64}$/), name: text(v.name, 64), description: text(v.description, 280, true), legs,
    cashWeightBps: integer(v.cashWeightBps, 0, 9999), creatorFeeBps: integer(v.creatorFeeBps, 0, 1000),
    issuedAt: integer(v.issuedAt, 1, Number.MAX_SAFE_INTEGER), expiresAt: integer(v.expiresAt, 1, Number.MAX_SAFE_INTEGER) };
  if ((d.version === 1) !== (d.previousVersionHash === null) || d.expiresAt <= d.issuedAt || d.expiresAt - d.issuedAt > 600
    || new Set(legs.map((l) => l.instrument)).size !== legs.length || legs.some((l) => l.instrument === "XTXCCASHRESERVE")
    || legs.reduce((n, l) => n + l.weightBps, d.cashWeightBps) !== 10000) fail();
  return d;
}
export function strategyMessage(value: StrategyDocument): string {
  const d = parseStrategyDocument(value);
  return `XTXC Strategy Publication\nNetwork: solana:mainnet\nCreator: ${d.creator}\nStrategy nonce: ${d.nonce}\nVersion: ${d.version}\nPrevious version: ${d.previousVersionHash ?? "none"}\nCatalog: ${d.catalogRevision}\nName: ${d.name}\nDescription: ${d.description}\n${d.legs.map((l) => `${l.instrument}: ${l.weightBps} bps`).join("\n")}\nCash: ${d.cashWeightBps} bps\nCreator fee: ${d.creatorFeeBps} bps of new profits\nIssued at: ${d.issuedAt}\nExpires at: ${d.expiresAt}\nPublish composition only. No trade, transfer or spending permission.`;
}
export async function strategyIdentity(d: StrategyDocument) {
  const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");
  const message = strategyMessage(d);
  const [id, versionHash] = await Promise.all([sha(`XTXC_STRATEGY_V1\0${d.creator}\0${d.nonce}`), sha(message)]);
  return { strategyId: `stks_${id}`, versionHash, message };
}
export async function verifyStrategyChallenge(value: StrategyResponse, document: StrategyDocument): Promise<StrategyChallenge> {
  if (value.schema !== "xtxc.strategy-challenge/v1") fail();
  const expected = await strategyIdentity(document);
  if (value.message !== expected.message || value.strategyId !== expected.strategyId || value.versionHash !== expected.versionHash
    || strategyMessage(value.document) !== expected.message) fail();
  return value;
}
function publication(value: unknown): StrategyPublication {
  const v = object(value); exact(v, ["strategyId", "versionHash", "document", "signature"]);
  return { strategyId: str(v.strategyId, ID), versionHash: str(v.versionHash, HASH), document: parseStrategyDocument(v.document), signature: str(v.signature, /^[A-Za-z0-9+/]{86}==$/) };
}
export function parseStrategyResponse(value: unknown): StrategyResponse {
  const v = object(value);
  if (v.schema === "xtxc.strategies/v1") {
    if (!Array.isArray(v.strategies) || v.strategies.length > 50 || typeof v.publicationEnabled !== "boolean" || !Array.isArray(v.compositionInstruments) || v.compositionInstruments.length > 10000) fail();
    const compositionInstruments = v.compositionInstruments.map((s) => str(s, /^[A-Z][A-Z0-9.]{0,31}$/));
    if (new Set(compositionInstruments).size !== compositionInstruments.length) fail();
    const strategies = v.strategies.map(publication), total = integer(v.total, 0, 10000), nextOffset = v.nextOffset === null ? null : integer(v.nextOffset, 1, total);
    if (new Set(strategies.map((p) => p.strategyId)).size !== strategies.length) fail();
    return { schema: v.schema, catalogRevision: str(v.catalogRevision, HASH), compositionInstruments, revision: str(v.revision, /^(empty|[a-f0-9]{64})$/), publicationEnabled: v.publicationEnabled, total, nextOffset, strategies };
  }
  if (v.schema === "xtxc.strategy/v1") return { schema: v.schema, publication: publication(v.publication), latestVersionHash: str(v.latestVersionHash, HASH) };
  if (v.schema === "xtxc.strategy-challenge/v1") return { schema: v.schema, strategyId: str(v.strategyId, ID), versionHash: str(v.versionHash, HASH), document: parseStrategyDocument(v.document), message: str(v.message, /^[\s\S]{1,4096}$/) };
  if (v.schema === "xtxc.strategy-preview/v1") {
    if (v.inputAsset !== "USDC" || v.atomic !== false || v.submitAllowed !== false || !Array.isArray(v.legs) || v.legs.length < 2 || v.legs.length > 16 || !Array.isArray(v.sharedPools) || v.sharedPools.length > 256) fail();
    const legs = v.legs.map((l) => { const r = object(l); return { instrument: str(r.instrument, /^[A-Z][A-Z0-9.]{0,31}$/), weightBps: integer(r.weightBps, 1, 10000), inputAtoms: str(r.inputAtoms, UINT), status: integer(r.status, 200, 599), quote: object(r.quote) }; });
    const inputAtoms = str(v.inputAtoms, UINT), cashAtoms = str(v.cashAtoms, UINT);
    if (legs.reduce((n, l) => n + BigInt(l.inputAtoms), BigInt(cashAtoms)) !== BigInt(inputAtoms) || new Set(legs.map((l) => l.instrument)).size !== legs.length) fail();
    return { schema: v.schema, strategyId: str(v.strategyId, ID), versionHash: str(v.versionHash, HASH), currentCatalogRevision: str(v.currentCatalogRevision, HASH), inputAsset: "USDC", inputAtoms, cashAtoms, legs,
      sharedPools: v.sharedPools.map((p) => str(p, /^[a-zA-Z0-9:_-]{1,128}$/)), atomic: false, submitAllowed: false };
  }
  return fail();
}
export function percentBps(value: string): number {
  if (!/^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$/.test(value)) fail();
  const [whole, fraction = ""] = value.split("."); return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
export function strategyInputAtoms(value: string): string {
  if (!/^(0|[1-9][0-9]{0,9})(\.[0-9]{1,6})?$/.test(value)) fail();
  const [whole, fraction = ""] = value.split("."); const n = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, "0"));
  if (n < 1n || n > 10000000000000000n) fail(); return n.toString();
}
export function strategyShareEstimate(leg: StrategyPreview["legs"][number]): string | null {
  if (leg.status !== 200 || leg.quote.schema !== "skew.stockmesh.exposure-quote/v2" || leg.quote.instrument !== leg.instrument
    || leg.quote.inAmountAtoms !== leg.inputAtoms || leg.quote.inputSymbol !== "USDC") return null;
  const exposure = leg.quote.exposure as { estimatedQ32?: unknown; unit?: unknown } | undefined;
  if (exposure?.unit !== "UNDERLYING_SHARE_Q32" || typeof exposure.estimatedQ32 !== "string" || !/^[1-9][0-9]{0,19}$/.test(exposure.estimatedQ32)) return null;
  const n = BigInt(exposure.estimatedQ32), scale = 1n << 32n;
  const fraction = ((n % scale) * 1000000n / scale).toString().padStart(6, "0").replace(/0+$/, "");
  return `${n / scale}${fraction ? `.${fraction}` : ""}`;
}
