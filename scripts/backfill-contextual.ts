import { loadEnv } from "../lib/env";
import { pool, query } from "../lib/db";

/**
 * Backfill `filing_chunks.contextual_content`.
 *
 * The generated `fts` column is built from `coalesce(contextual_content,
 * content)`. Without the contextual header the "contextual hybrid RRF" arm is
 * byte-identical to the plain hybrid arm, so the retrieval ablation measures
 * nothing. The header is deterministic metadata only — company, document type,
 * fiscal period and the chunk's own page — never model-written text.
 *
 *   npx tsx scripts/backfill-contextual.ts
 *
 * Idempotent: rows that already have a contextual header are left untouched.
 */

interface Row {
  id: number;
  ticker: string;
  quarter: string;
  doc_type: string | null;
  page_number: number;
  content: string;
  company: string | null;
}

export function contextualHeader(row: {
  company: string | null;
  ticker: string;
  docType: string | null;
  quarter: string;
  pageNumber: number;
}): string {
  const company = (row.company ?? row.ticker).trim();
  const docType = (row.docType ?? "transcript").trim();
  return `[${company} | ${docType} | ${row.quarter} | Page ${row.pageNumber}]`;
}

async function main() {
  loadEnv();
  const rows = await query<Row>(
    `select fc.id, fc.ticker, fc.quarter, fc.doc_type, fc.page_number, fc.content,
            coalesce(isx.company, im.company_name) as company
       from filing_chunks fc
       left join indexed_stocks isx on isx.ticker = fc.ticker
       left join instruments im on im.isin = fc.isin
      where fc.contextual_content is null
      order by fc.ticker, fc.page_number, fc.chunk_index`,
  );

  if (rows.length === 0) {
    console.log("contextual_content: nothing to backfill");
  } else {
    const client = await pool().connect();
    try {
      await client.query("begin");
      for (const row of rows) {
        const header = contextualHeader({
          company: row.company,
          ticker: row.ticker,
          docType: row.doc_type,
          quarter: row.quarter,
          pageNumber: row.page_number,
        });
        await client.query(`update filing_chunks set contextual_content = $2 where id = $1`, [
          row.id,
          `${header}\n${row.content}`,
        ]);
      }
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }
    console.log(`contextual_content: backfilled ${rows.length} chunks`);
  }

  const remaining = await query<{ n: number }>(
    `select count(*)::int as n from filing_chunks where contextual_content is null`,
  );
  const sample = await query<{ contextual_content: string }>(
    `select contextual_content from filing_chunks where contextual_content is not null limit 1`,
  );
  console.log(`contextual_content: ${remaining[0]?.n ?? 0} null rows remain`);
  if (sample[0]) console.log(`sample: ${sample[0].contextual_content.split("\n")[0]}`);
  await pool().end();
}

main().catch(async (err) => {
  console.error(err);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
