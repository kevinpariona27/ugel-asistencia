import { Injectable } from "@nestjs/common";

export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

@Injectable()
export class CacheService {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private hits = 0;
  private misses = 0;

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.misses++;
      return null;
    }
    this.hits++;
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlSeconds = 300): void {
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }

  /**
   * Patrón Singleflight / Coalescencia de peticiones:
   * Evita el thundering herd / cache stampede cuando cientos de VUs
   * consultan simultáneamente la misma clave agregada aún no cacheada.
   */
  async getOrFetch<T>(
    key: string,
    fetchFn: () => Promise<T>,
    ttlSeconds = 300,
  ): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== null) return cached;

    let promise = this.inFlight.get(key) as Promise<T> | undefined;
    if (!promise) {
      promise = (async () => {
        try {
          const val = await fetchFn();
          this.set(key, val, ttlSeconds);
          return val;
        } finally {
          this.inFlight.delete(key);
        }
      })();
      this.inFlight.set(key, promise);
    }
    return promise;
  }

  /**
   * Invalidación granular por evento (ADR-012 / Decisión 1).
   * Cuando llega un evento de consolidación para una IE y fecha, se invalida
   * EXCLUSIVAMENTE la entrada de esa IE y el agregado UGEL de esa fecha.
   * Las demás fechas y las otras 92 II.EE. permanecen en caché.
   */
  invalidateGranular(
    ieId: string,
    date: string,
  ): { invalidatedKeys: string[]; preservedKeysCount: number } {
    const period = date.slice(0, 7);
    const targetPrefixes = [
      `dash:ie:${ieId}:${date}`,
      `dash:ugel:${date}`,
      `dash:ugel:all`,
      `dash:ugel`,
      `report:f01:${ieId}:${period}`,
      `report:f02:${ieId}:${period}`,
    ];

    const invalidatedKeys: string[] = [];
    for (const key of Array.from(this.store.keys())) {
      if (targetPrefixes.some((prefix) => key.startsWith(prefix))) {
        this.store.delete(key);
        invalidatedKeys.push(key);
      }
    }

    return {
      invalidatedKeys,
      preservedKeysCount: this.store.size,
    };
  }

  has(key: string): boolean {
    return this.get(key) !== null;
  }

  getStats(): { totalKeys: number; hits: number; misses: number; keys: string[] } {
    return {
      totalKeys: this.store.size,
      hits: this.hits,
      misses: this.misses,
      keys: Array.from(this.store.keys()),
    };
  }

  clear(): void {
    this.store.clear();
  }
}
