/**
 * The GMX-Solana SDK is Rust compiled to WebAssembly and packaged for bundlers. It is loaded here by hand, once,
 * outside the bundle: read the .wasm, instantiate it against the package's own glue module.
 *
 * The glue looks for a global `module.require` when the Rust side wants randomness (order nonces). We pass our
 * own nonce, and lend it a `module` only for the length of a call in case another path asks.
 */
import "server-only";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

export type GmxSdk = typeof import("@gmsol-labs/gmsol-sdk");
const gSdk = globalThis as unknown as { __etGmxSdk?: Promise<GmxSdk> };
// the real Node require: the bundler would otherwise swap in its own, which cannot load from disk
declare const __non_webpack_require__: NodeJS.Require | undefined;
const nodeRequire: NodeJS.Require = typeof __non_webpack_require__ !== "undefined" ? __non_webpack_require__ : require;
/** Next's standalone server runs from .next/standalone with its traced node_modules beside it; the release root (two up) has the full install. */
function sdkDir(): string {
  for (const base of [process.cwd(), path.join(process.cwd(), "..", ".."), path.join(process.cwd(), "web")]) {
    const dir = path.join(base, "node_modules", "@gmsol-labs", "gmsol-sdk");
    if (fs.existsSync(path.join(dir, "index_bg.wasm"))) return dir;
  }
  throw new Error("GMX SDK is not installed");
}

async function load(): Promise<GmxSdk> {
  const dir = sdkDir();
  const glue = await import(/* webpackIgnore: true */ pathToFileURL(path.join(dir, "index_bg.js")).href);
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(path.join(dir, "index_bg.wasm")), { "./index_bg.js": glue });
  glue.__wbg_set_wasm(instance.exports);
  (instance.exports as unknown as { __wbindgen_start: () => void }).__wbindgen_start();
  return glue as GmxSdk;
}
/** Single process-wide WASM instance shared across all Next.js route chunks so index_bg.js is never re-bound. */
export function gmxSdk(): Promise<GmxSdk> {
  gSdk.__etGmxSdk ??= load().catch((e) => { delete gSdk.__etGmxSdk; throw e; });
  return gSdk.__etGmxSdk;
}
/** Runs a synchronous SDK call with `module.require` available to the glue. */
export function withNode<T>(fn: () => T): T {
  const g = globalThis as unknown as { module?: unknown };
  const had = "module" in g, before = g.module;
  if (!had) g.module = { require: nodeRequire };
  try { return fn(); } finally { if (!had) delete g.module; else g.module = before; }
}
