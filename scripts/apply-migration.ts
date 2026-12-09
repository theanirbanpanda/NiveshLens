import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../lib/env";
import { pool } from "../lib/db";

/**
 * Apply supabase/migrations/202612_hardening.sql inside one transaction.
 * Prints the migration status and the resulting vector column type so the
 * local verification gate can prove the halfvec upgrade actually happened.
 */
async function main() {
  loadEnv();
  const file = path.join(process.cwd(), "supabase", "migrations", "202612_hardening.sql");
  const sql = fs.readFileSync(file, "utf8");
  const client = await pool().connect();
  try {
    await client.query("begin");
    await client.query(sql);
    await client.query("commit");
    console.log(`migration applied: ${path.relative(process.cwd(), file)}`);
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
        and table_name in ('instruments','eod_prices','company_fundamentals','telemetry_runs','query_cache','index_closes','filings')
      order by table_name`,
  );
  const fn = await pool().query<{ proname: string }>(
    `select proname from pg_proc where proname in ('hybrid_search_chunks','match_query_cache','cleanup_telemetry') order by proname`,
  );
  console.log(`filing_chunks.embedding: ${col.rows[0]?.udt_name ?? "missing"}`);
  console.log(`new tables: ${tables.rows.map((r) => r.table_name).join(", ") || "none"}`);
  console.log(`new functions: ${fn.rows.map((r) => r.proname).join(", ") || "none"}`);
  await pool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
