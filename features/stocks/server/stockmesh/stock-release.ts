// Server-only deployment metadata. This never supplies wallet authority.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { ServiceExchangeError } from "./service-exchange/errors.ts";

const FILES = { catalog: "catalog.json", manifest: "quote-manifest.json", secondary: "secondary.json", contracts: "contracts.json", identities: "identities.json" } as const;
type Kind = keyof typeof FILES;
type Document = {
  schema: "xtxc.stockmesh-release/v1"; network: "mainnet-beta"; engineBinarySha256: string;
  artifacts: Record<Kind, { file: string; sha256: string }>;
  counts: Record<"instruments" | "products" | "banks" | "lanes", number>;
  worlds: Record<string, string>;
};
export type StockRelease = { id: string; document: Document; paths: Record<Kind, string> };
const HASH = /^[a-f0-9]{64}$/;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function invalid(reason = "metadata"): never {
  // Internal classification only: never include deployment values or tokens.
  console.error("stock-release-unavailable", reason);
  throw new ServiceExchangeError("STOCKLANA_RELEASE_CONFIG", "Trading configuration is being updated. Try again shortly.", 503);
}
function stamp(path: string, bound: number) {
  const s = lstatSync(path, { bigint: true });
  if (!s.isFile() || s.size < 1n || s.size > BigInt(bound)) invalid();
  return [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
}
function bytes(path: string, limit: number) {
  const before = stamp(path, limit), data = readFileSync(path);
  if (data.length > limit || stamp(path, limit) !== before) invalid();
  return data;
}
let cache: { path: string; stamps: string; release: StockRelease } | undefined;

export function stockRelease(env: Record<string, string | undefined> = process.env): StockRelease | undefined {
  const pin = env.SKEW_STOCK_RELEASE_SHA256;
  const path = env.SKEW_STOCK_RELEASE_FILE ?? (pin !== undefined ? join(process.cwd(), "data", "stock-catalog", "release", "release.json") : undefined);
  if (path === undefined) return undefined;
  try {
    // Empty retired deployment overrides carry no configuration. Non-empty
    // overrides still fail closed rather than mixing two release generations.
    if (pin !== undefined && !HASH.test(pin)) invalid("pin-format");
    if (!isAbsolute(path)) invalid("path-format");
    if (["SKEW_STOCK_CATALOG_FILE", "SKEW_STOCK_QUOTE_MANIFEST_FILE", "SKEW_STOCKLANA_LEGACY_MANIFEST_SHA256"]
      .some(key => Boolean(env[key]?.trim()))) invalid("mixed-overrides");
    const paths = Object.fromEntries(Object.entries(FILES).map(([key, file]) => [key, join(dirname(path), file)])) as Record<Kind, string>;
    const stamps = [stamp(path, 32_768), ...Object.values(paths).map(p => stamp(p, 32 * 1024 * 1024))].join("|");
    if (cache?.path === path && cache.stamps === stamps) {
      if (pin !== undefined && pin !== cache.release.id) invalid();
      return cache.release;
    }
    const wire = bytes(path, 32_768), document = JSON.parse(wire.toString()) as Document;
    if (pin !== undefined && pin !== digest(wire)) invalid("pin-mismatch");
    if (Object.keys(document).sort().join() !== "artifacts,counts,engineBinarySha256,network,schema,worlds"
      || document.schema !== "xtxc.stockmesh-release/v1" || document.network !== "mainnet-beta"
      || !HASH.test(document.engineBinarySha256) || !document.artifacts || !document.counts
      || Object.keys(document.artifacts).sort().join() !== Object.keys(FILES).sort().join()
      || Object.keys(document.counts).sort().join() !== "banks,instruments,lanes,products"
      || Object.values(document.counts).some(n => !Number.isSafeInteger(n) || n < 1 || n > 100_000)
      || !document.worlds || Object.keys(document.worlds).length > 4096
      || Object.entries(document.worlds).some(([file, hash]) => !/^[a-zA-Z0-9][a-zA-Z0-9-]*\.json$/.test(file) || !HASH.test(hash))) invalid();
    for (const kind of Object.keys(FILES) as Kind[]) {
      const artifact = document.artifacts[kind];
      if (!artifact || Object.keys(artifact).sort().join() !== "file,sha256" || artifact.file !== FILES[kind]
        || !HASH.test(artifact.sha256) || digest(bytes(paths[kind], 32 * 1024 * 1024)) !== artifact.sha256) invalid();
    }
    const release = { id: digest(wire), document, paths };
    // File changes invalidate the parsed cache. Bundles are deployed immutably.
    cache = { path, stamps, release };
    return release;
  } catch (error) {
    if (error instanceof ServiceExchangeError) throw error;
    const code = (error as { code?: string })?.code;
    invalid(code === "ENOENT" ? "artifact-missing" : "artifact-read");
  }
}

export function assertStockReleaseBinding(payload: unknown, release: StockRelease) {
  const binding = (payload as { releaseBinding?: Record<string, unknown> } | null)?.releaseBinding;
  if (!binding || binding.schema !== "xtxc.release-binding/v1" || binding.releaseSha256 !== release.id
    || binding.engineBinarySha256 !== release.document.engineBinarySha256
    || binding.catalogSha256 !== release.document.artifacts.catalog.sha256
    || binding.manifestSha256 !== release.document.artifacts.manifest.sha256
    || binding.contractsSha256 !== release.document.artifacts.contracts.sha256) {
    throw new ServiceExchangeError("STOCKLANA_RELEASE_MISMATCH", "Trading configuration changed. Refresh before placing an order.", 409);
  }
}
