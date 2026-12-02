import { neon } from "@neondatabase/serverless";
import { within } from "./providers.ts";

export function cache(signal: AbortSignal) {
  const connection = process.env.DATABASE_URL;
  const sql = () => connection ? neon(connection, { fetchOptions: { signal: within(signal, 650) } }) : null;
  return {
    async get<T>(key: string): Promise<T | undefined> {
      try {
        const client = sql();
        if (!client) return undefined;
        const rows = await client`SELECT payload FROM comparison_cache WHERE cache_key = ${key} AND expires_at > now()`;
        return rows[0]?.payload as T | undefined;
      } catch {
        return undefined;
      }
    },
    async set(key: string, value: unknown, expiresInSeconds: number) {
      try {
        const client = sql();
        if (!client) return;
        await client`INSERT INTO comparison_cache (cache_key, payload, expires_at)
          VALUES (${key}, ${JSON.stringify(value)}::jsonb, now() + ${expiresInSeconds}::int * interval '1 second')
          ON CONFLICT (cache_key) DO UPDATE SET payload = EXCLUDED.payload, expires_at = EXCLUDED.expires_at`;
      } catch {
        // Cache failure leaves the live comparison usable.
      }
    },
  };
}

export type Cache = ReturnType<typeof cache>;
