// Snapshot cache with epoch-based invalidation. Pure module.
// A snapshot is collected in parallel and not quickly; if the order or settings
// changed during collection (the cache was reset), the result of such a
// collection must not be written to the cache — otherwise the settings page
// would show the previous list until the TTL expires (regression of 07-12).

export class SnapshotCache<T> {
  private value: T | null = null;
  private fetchedAt = 0;
  private epoch = 0;

  /** The epoch at which a collection starts. */
  currentEpoch(): number {
    return this.epoch;
  }

  /** Reset the cache: the next snapshot is rebuilt; collections started earlier are not stored. */
  invalidate(): void {
    this.value = null;
    this.epoch += 1;
  }

  /** A fresh snapshot or null. */
  get(nowMs: number, ttlMs: number): T | null {
    return this.value !== null && nowMs - this.fetchedAt < ttlMs ? this.value : null;
  }

  /** Store a snapshot started at startedEpoch; false — the cache was reset during collection, the snapshot is stale. */
  store(value: T, startedEpoch: number, nowMs: number): boolean {
    if (startedEpoch !== this.epoch) return false;
    this.value = value;
    this.fetchedAt = nowMs;
    return true;
  }

  clear(): void {
    this.value = null;
  }
}
