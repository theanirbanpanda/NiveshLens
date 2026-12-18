import { Pool } from "pg";
import { requireEnv } from "./env";

/**
 * Single shared Postgres pool (Supabase Supavisor, session mode).
 * Node keeps the process warm in dev; in serverless each invocation builds one.
 */
const globalForPg = globalThis as unknown as { __nlPool?: Pool };

/**
 * `pg` v8 treats `sslmode=require` in a connection string as `verify-full`,
 * which rejects the Supabase pooler's certificate chain even though TLS is
 * enforced explicitly below. Strip the parameter so the `ssl` config stays
 * authoritative, and accept the URL whether or not it carries `sslmode`.
 */
function databaseUrl(): string {
  const raw = requireEnv("DATABASE_URL");
  try {
    const url = new URL(raw);
    url.searchParams.delete("sslmode");
    url.searchParams.delete("uselibpqcompat");
    // Supabase's session-mode pooler caps every serverless client at 15
    // connections. Parallel reads across warm Vercel instances exhaust that
    // budget and every query starts returning database_unavailable. Transaction
    // mode (port 6543) multiplexes queries over the same pool; override with
    // DB_POOLER_PORT if a deployment needs a different port.
    const override = process.env.DB_POOLER_PORT;
    const isSupabasePooler = /\.pooler\.supabase\.com$/i.test(url.hostname);
    if (override) {
      url.port = override;
    } else if (isSupabasePooler && (!url.port || url.port === "5432")) {
      url.port = "6543";
    }
    return url.toString();
  } catch {
    return raw;
  }
}

export function pool(): Pool {
  if (!globalForPg.__nlPool) {
    const timeoutNumber = (name: string, fallback: number) => {
      const parsed = Number(process.env[name]);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    };
    const statementTimeout = timeoutNumber("DB_STATEMENT_TIMEOUT_MS", 30_000);
    const created = new Pool({
      connectionString: databaseUrl(),
      max: 4,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: timeoutNumber("DB_CONNECTION_TIMEOUT_MS", 10_000),
      statement_timeout: statementTimeout,
      query_timeout: timeoutNumber("DB_QUERY_TIMEOUT_MS", statementTimeout + 5_000),
      ssl: { rejectUnauthorized: false },
    });
    // An idle client can be dropped by the pooler (TLS reset). Without a
    // listener Node treats it as an unhandled 'error' event and exits the
    // process; the next query simply gets a fresh client.
    created.on("error", (err) => {
      console.error(`[db] idle client error: ${err instanceof Error ? err.message : String(err)}`);
    });
    globalForPg.__nlPool = created;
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

/**
 * A pooled Supabase connection can be dropped by the pooler or by a laptop's
 * network stack (`EADDRNOTAVAIL`, `ECONNRESET`, `Connection terminated`). That
 * is a transport failure, not a bad query: retry once on a fresh client so one
 * hiccup cannot fail an entire eval case or ETL step.
 */
const TRANSIENT_DB =
  /EADDRNOTAVAIL|ECONNRESET|ETIMEDOUT|EPIPE|ECONNREFUSED|Connection terminated|connection error|57P01|08006|08003/i;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function query<T>(
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await pool().query(text, values);
      return res.rows as T[];
    } catch (err) {
      lastErr = err;
      const message = err instanceof Error ? err.message : String(err);
      if (attempt === 0 && TRANSIENT_DB.test(message)) {
        await sleep(600);
        continue;
      }
      break;
    }
  }
  // Do not let a network/Postgres failure masquerade as an empty result.
  throw new DatabaseUnavailableError(lastErr);
}

/** Fail-fast connectivity probe used before long jobs such as the eval. */
export async function pingDatabase(): Promise<void> {
  await query(`select 1 as ok`);
}
