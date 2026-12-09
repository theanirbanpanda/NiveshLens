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

/** Raised for any Postgres/network failure so callers can return HTTP 503. */
export class DatabaseUnavailableError extends Error {
  readonly detail = "database_unavailable";
  constructor(cause?: unknown) {
    super("database_unavailable");
    this.name = "DatabaseUnavailableError";
    this.cause = cause;
  }
}

export function isDatabaseUnavailable(err: unknown): boolean {
  return err instanceof DatabaseUnavailableError;
}

export async function query<T>(
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  try {
    const res = await pool().query(text, values);
    return res.rows as T[];
  } catch (err) {
    // Do not let a network/Postgres failure masquerade as an empty result.
    throw new DatabaseUnavailableError(err);
  }
}

/** Fail-fast connectivity probe used before long jobs such as the eval. */
export async function pingDatabase(): Promise<void> {
  await query(`select 1 as ok`);
}
