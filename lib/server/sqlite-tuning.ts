import type { DatabaseSync } from "node:sqlite";

export interface SqliteTuneOptions {
  /** Override process role detection (defaults to process.env.ET_ROLE). */
  role?: "web" | "worker" | "all";
  /** True when the database was opened with { readOnly: true }. */
  readOnly?: boolean;
  /** Override busy_timeout in milliseconds. */
  busyTimeoutMs?: number;
  /** SQLite page cache size in KiB (applied as negative PRAGMA cache_size). */
  cacheKb?: number;
  /** Optional memory-mapped I/O size in MiB. */
  mmapMb?: number;
}

/**
 * Apply low-latency SQLite settings that prevent event-loop stalls on the web trading path:
 *  - WAL mode + synchronous = NORMAL (avoids per-commit fsync stalls while remaining WAL crash-safe)
 *  - temp_store = MEMORY (avoids temporary disk I/O during GROUP BY / window queries)
 *  - Short busy_timeout on web (150-400 ms) so a worker checkpoint never freezes the web event loop for 5 seconds
 */
export function tuneSqlite(db: DatabaseSync, opts: SqliteTuneOptions = {}) {
  const role = opts.role ?? (process.env.ET_ROLE === "worker" ? "worker" : process.env.ET_ROLE === "web" ? "web" : "all");
  const busyMs = opts.busyTimeoutMs ?? (opts.readOnly ? 150 : role === "web" ? 400 : 5000);
  db.exec(`PRAGMA busy_timeout = ${Math.max(50, Math.floor(busyMs))};`);
  db.exec("PRAGMA temp_store = MEMORY;");
  if (opts.cacheKb && opts.cacheKb > 0) {
    db.exec(`PRAGMA cache_size = -${Math.max(2000, Math.floor(opts.cacheKb))};`);
  }
  if (opts.mmapMb && opts.mmapMb > 0) {
    try { db.exec(`PRAGMA mmap_size = ${Math.floor(opts.mmapMb) * 1024 * 1024};`); } catch { /* fs without mmap */ }
  }
  if (!opts.readOnly) {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA wal_autocheckpoint = 1000;");
  }
}
