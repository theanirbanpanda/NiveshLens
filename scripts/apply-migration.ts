import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../lib/env";
import { pool } from "../lib/db";

/**
 * Apply every supabase/migrations/*.sql file in lexical order, inside one
 * transaction, then print the schema state the verification gates assert on.
 * Idempotent: every statement in the migrations is `if not exists`.
 */
function migrationFiles(): string[] {
  const dir = path.join(process.cwd(), "supabase", "migrations");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

async function main() {
  loadEnv();
  const client = await pool().connect();
  try {
    await client.query("begin");
    // The base schema is idempotent (`if not exists` everywhere) and creates
    // the tables the incremental migrations then alter. A brand-new Supabase
    // project needs it before `filing_chunks`/`filings` can be touched.
    const base = path.join(process.cwd(), "supabase", "schema.sql");
    if (!fs.existsSync(base)) {
      throw new Error("supabase/schema.sql is missing");
    }
    await client.query(fs.readFileSync(base, "utf8"));
    console.log("schema applied: supabase/schema.sql");

    const files = migrationFiles();
    if (files.length === 0) {
      throw new Error("No supabase/migrations/*.sql files found");
    }
    for (const name of files) {
      const file = path.join(process.cwd(), "supabase", "migrations", name);
      await client.query(fs.readFileSync(file, "utf8"));
      console.log(`migration applied: supabase/migrations/${name}`);
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }

  const col = await pool().query<{ udt_name: string }>(
    `select udt_name from information_schema.columns
      where table_name = 'filing_chunks' and column_name = 'embedding'`,
  );
  const tables = await pool().query<{ table_name: string }>(
    `select table_name from information_schema.tables
      where table_schema = 'public'
        and table_name in (
          'instruments','eod_prices','company_fundamentals','telemetry_runs','query_cache',
          'index_closes','filings','company_risk_graph','ipo_proceeds_utilization',
          'ipo_lockins','management_promises','eval_snapshots'
        )
      order by table_name`,
  );
  const idx = await pool().query<{ indexname: string; tablename: string }>(
    `select indexname, tablename from pg_indexes
      where schemaname = 'public'
        and tablename in (
          'company_risk_graph','ipo_proceeds_utilization','ipo_lockins',
          'management_promises','eval_snapshots'
        )
        and indexdef ilike '%(isin)%'
      order by tablename, indexname`,
  );
  const fn = await pool().query<{ proname: string }>(
    `select proname from pg_proc
      where proname in ('hybrid_search_chunks','match_query_cache','cleanup_telemetry')
      order by proname`,
  );
  console.log(`filing_chunks.embedding: ${col.rows[0]?.udt_name ?? "missing"}`);
  console.log(`tables: ${tables.rows.map((r) => r.table_name).join(", ") || "none"}`);
  console.log(`isin indexes: ${idx.rows.map((r) => `${r.tablename}.${r.indexname}`).join(", ") || "none"}`);
  console.log(`functions: ${fn.rows.map((r) => r.proname).join(", ") || "none"}`);
  await pool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
