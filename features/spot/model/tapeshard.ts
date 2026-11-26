/**
 * Shard watched token/pool addresses across Yellowstone gRPC transaction filters.
 *
 * The node's Yellowstone gRPC plugin allows up to 8 transaction filters per stream and up to 1,000
 * `accountInclude` addresses per filter. Reserving 1 slot for followed wallets leaves 7 shards
 * (up to 7,000 watched keys) instead of truncating silently at 1,000 keys.
 */
export const MAX_TAPE_SHARDS = 7;
export const MAX_KEYS_PER_SHARD = 1000;

export interface TapeEntry {
  mint: string;
  pools: readonly string[];
  listeners: number;
  touched: number;
}

export interface TapeShardPlan {
  shards: { name: string; keys: string[] }[];
  watchedMints: number;
  watchedKeys: number;
  capacityKeys: number;
  overflowMints: string[];
}

export function planTapeShards(
  entries: readonly TapeEntry[],
  maxShards = MAX_TAPE_SHARDS,
  maxKeysPerShard = MAX_KEYS_PER_SHARD,
): TapeShardPlan {
  const ranked = [...entries].sort(
    (a, b) =>
      (b.listeners > 0 ? 1 : 0) - (a.listeners > 0 ? 1 : 0) ||
      b.listeners - a.listeners ||
      b.touched - a.touched,
  );
  const shards: { name: string; keys: string[] }[] = [];
  const seen = new Set<string>();
  const overflowMints: string[] = [];
  let watchedMints = 0;
  let watchedKeys = 0;

  let current: string[] = [];
  const flush = () => {
    if (!current.length) return;
    shards.push({ name: `tape_${shards.length}`, keys: current });
    current = [];
  };

  for (const entry of ranked) {
    const fresh: string[] = [];
    if (!seen.has(entry.mint)) fresh.push(entry.mint);
    for (const pool of entry.pools) {
      if (pool && !seen.has(pool) && !fresh.includes(pool)) fresh.push(pool);
    }
    if (!fresh.length) {
      watchedMints += 1;
      continue;
    }
    if (fresh.length > maxKeysPerShard) {
      overflowMints.push(entry.mint);
      continue;
    }
    if (current.length + fresh.length > maxKeysPerShard) {
      flush();
      if (shards.length >= maxShards) {
        overflowMints.push(entry.mint);
        continue;
      }
    }
    for (const k of fresh) seen.add(k);
    current.push(...fresh);
    watchedMints += 1;
    watchedKeys += fresh.length;
  }
  flush();

  return {
    shards,
    watchedMints,
    watchedKeys,
    capacityKeys: maxShards * maxKeysPerShard,
    overflowMints,
  };
}

export function isTapeFilter(name: string): boolean {
  return name === "tape" || name.startsWith("tape_");
}
