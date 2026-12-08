import { Pool } from "pg";
import { requireEnv } from "./env";

/**
 * Single shared Postgres pool (Supabase Supavisor, session mode).
 * Node keeps the process warm in dev; in serverless each invocation builds one.
 */
const globalForPg = globalThis as unknown as { __nlPool?: Pool };

export function pool(): Pool {
  if (!globalForPg.__nlPool) {
    globalForPg.__nlPool = new Pool({
      connectionString: requireEnv("DATABASE_URL"),
      max: 4,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 15_000,
      ssl: { rejectUnauthorized: false },
    });
  }
  return globalForPg.__nlPool;
}

export async function query<T>(
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  const res = await pool().query(text, values);
  return res.rows as T[];
}
