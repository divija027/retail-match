export type Cache = {
  get<T>(key: string): Promise<T | null>;
  put(key: string, value: unknown, ttlSeconds: number): Promise<void>;
};
export type KV = {
  get(key: string, type: "json"): Promise<unknown>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
};

// Fail-open: a cache outage only costs speed, never an answer.
export function kvCache(kv: KV): Cache {
  return {
    async get<T>(key: string) {
      try { return await kv.get(key, "json") as T | null; } catch { return null; }
    },
    async put(key, value, ttlSeconds) {
      try { await kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttlSeconds) }); } catch { /* fail open */ }
    },
  };
}

export function memoryCache(): Cache {
  const store = new Map<string, { value: string; expires: number }>();
  return {
    async get<T>(key: string) {
      const hit = store.get(key);
      return hit && hit.expires > Date.now() ? JSON.parse(hit.value) as T : null;
    },
    async put(key, value, ttlSeconds) {
      store.set(key, { value: JSON.stringify(value), expires: Date.now() + ttlSeconds * 1000 });
    },
  };
}
