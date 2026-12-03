/**
 * Tiny O(1) bounded LRU cache backed by ES Map insertion order.
 * Pure TypeScript (zero DOM dependencies) so it works cleanly in Node SSR,
 * main-thread Tier 1 baking, and GPU worker hosts.
 */
export class LruCache<K, V> {
  private readonly map = new Map<K, V>();
  private readonly maxEntries: number;
  private hitsCount = 0;
  private missesCount = 0;

  constructor(maxEntries: number) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.map.size;
  }

  get hits(): number {
    return this.hitsCount;
  }

  get misses(): number {
    return this.missesCount;
  }

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) {
      this.missesCount += 1;
      return undefined;
    }
    this.hitsCount += 1;
    // Refresh recency in O(1)
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, value: V, onEvict?: (evictedKey: K, evictedValue: V) => void): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next();
      if (!oldest.done) {
        const evictedVal = this.map.get(oldest.value);
        this.map.delete(oldest.value);
        if (onEvict && evictedVal !== undefined) onEvict(oldest.value, evictedVal);
      }
    }
    this.map.set(key, value);
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  clear(onEvict?: (evictedKey: K, evictedValue: V) => void): void {
    if (onEvict) {
      for (const [k, v] of this.map) onEvict(k, v);
    }
    this.map.clear();
  }

  resetStats(): void {
    this.hitsCount = 0;
    this.missesCount = 0;
  }
}
