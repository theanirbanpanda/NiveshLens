import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../lib/env";
import { pool } from "../lib/db";

/**
 * Seed `instruments` from the committed NSE/ISIN/BSE map and backfill the
 * filing corpus with canonical ISINs, doc metadata and contextual headers.
 *
 * This is real exchange metadata (NSE EQUITY_L + BSE scrip master), not a mock.
 * The daily ETL refreshes the same rows with Dhan's scrip master and adds
 * ASM/GSM/series flags; this script exists so a fresh clone can run retrieval
 * before the first ETL job.
 */

interface StockEntry {
  nse: string;
  isin: string;
  name: string;
  bse: string | null;
}

interface MapFile {
  stocks: Record<string, StockEntry>;
}

const SUFFIX = /-(E|BE|BZ|EQ|N|SM|ST|XT)$/i;

function assetType(isin: string): "EQUITY" | "ETF" | "OTHER" {
  if (isin.startsWith("INF")) return "ETF";
  if (isin.startsWith("INE")) return "EQUITY";
  return "OTHER";
}

export function contextualHeader(row: {
  ticker: string;
  docType: string;
  quarter: string;
  filingDate?: string | null;
  page: number;
}): string {
  return `[${row.ticker} | ${row.docType} | ${row.quarter} | ${row.filingDate ?? "n.d."} | Page ${row.page}]`;
}

async function main() {
  loadEnv();
  const file = path.join(process.cwd(), "data", "isin-bse-map.json");
  const map = JSON.parse(fs.readFileSync(file, "utf8")) as MapFile;

  // Deduplicate by canonical ISIN. A broker suffix (GOLDIETF-E) must resolve to
  // the same instrument as the clean symbol (GOLDIETF).
  const byIsin = new Map<string, StockEntry>();
  for (const [key, entry] of Object.entries(map.stocks)) {
    if (!entry.isin) continue;
    const clean = (entry.nse || key).replace(SUFFIX, "");
    const candidate: StockEntry = { ...entry, nse: clean };
    const existing = byIsin.get(entry.isin);
    if (!existing) {
      byIsin.set(entry.isin, candidate);
    } else if (SUFFIX.test(existing.nse) && !SUFFIX.test(clean)) {
      byIsin.set(entry.isin, candidate);
    }
  }

  const client = await pool().connect();
  let inserted = 0;
  try {
    await client.query("begin");
    for (const e of byIsin.values()) {
      await client.query(
        `insert into instruments (isin, nse_symbol, bse_scrip_code, company_name, asset_type, series)
         values ($1,$2,$3,$4,$5,null)
         on conflict (isin) do update set
           nse_symbol = coalesce(excluded.nse_symbol, instruments.nse_symbol),
           bse_scrip_code = coalesce(excluded.bse_scrip_code, instruments.bse_scrip_code),
           company_name = coalesce(excluded.company_name, instruments.company_name),
           asset_type = excluded.asset_type,
           updated_at = now()`,
        [e.isin, e.nse, e.bse, e.name, assetType(e.isin)],
      );
      inserted++;
    }

    const backfill = await client.query(
      `update filing_chunks f
          set isin = i.isin
         from instruments i
        where f.isin is null
          and upper(i.nse_symbol) = upper(f.ticker)`,
    );

    const enriched = await client.query(
      `update filing_chunks
          set fiscal_period = coalesce(fiscal_period, quarter),
              doc_type = coalesce(doc_type, 'transcript'),
              doc_id = coalesce(doc_id, ticker || ':' || quarter),
              contextual_content = coalesce(
                contextual_content,
                '[' || ticker || ' | transcript | ' || quarter || ' | n.d. | Page ' || page_number || '] ' || content
              )
        where isin is not null
          and (fiscal_period is null or doc_type is null or doc_id is null or contextual_content is null)`,
    );

    await client.query("commit");
    console.log(`instruments: ${inserted} upserted from ${Object.keys(map.stocks).length} symbols`);
    console.log(`filing_chunks: ${backfill.rowCount} ISINs backfilled, ${enriched.rowCount} metadata rows enriched`);
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
    await pool().end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
