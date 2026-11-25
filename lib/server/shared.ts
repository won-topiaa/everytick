/**
 * One instance per process. Next bundles instrumentation and each route separately, so plain
 * module-level caches are not shared between them; anything warmed at startup must live here.
 */
export function shared<T>(name: string, make: () => T): T {
  const g = globalThis as unknown as Record<string, T>;
  const key = "__et_" + name;
  if (!(key in g)) g[key] = make();
  return g[key];
}

/** The instance if something already made it, without creating one. */
export function peek<T>(name: string): T | null {
  const g = globalThis as unknown as Record<string, T>;
  return ("__et_" + name) in g ? g["__et_" + name] : null;
}
