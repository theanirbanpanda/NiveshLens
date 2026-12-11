import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadEnv, requireEnv } from "../lib/env";
import { pool, query } from "../lib/db";
import { chunkPages, type ParsedPage } from "../lib/chunk";
import { embedDocuments, embedQuery, toPgVector, EMBEDDING_DIM } from "../lib/embeddings";
import manifestJson from "./corpus-manifest.json";

/**
 * Phase 1 ingestion:
 *   PDF -> LlamaParse markdown (page-preserving) -> ~800-token chunks with
 *   ~100-token overlap -> Gemini embeddings -> filing_chunks (pgvector).
 *
 * Idempotent: parse output is cached by content checksum, and rows are upserted
 * on the natural key (ticker, quarter, page_number, chunk_index). A failed
 * embedding run never costs another LlamaParse credit.
 */

interface ManifestEntry {
  ticker: string;
  company: string;
  quarter: string;
  title: string;
  sourceUrl: string;
  file: string;
}

const API = "https://api.cloud.llamaindex.ai/api/v2/parse";
const MANIFEST = manifestJson as ManifestEntry[];

async function llamaParse(
  filePath: string,
  cacheKey: string,
): Promise<{ pages: ParsedPage[]; credits: number; jobId: string }> {
  const cacheDir = path.join(process.cwd(), ".eval-cache", "parse");
  const cacheFile = path.join(cacheDir, `${cacheKey}.json`);
  if (fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as {
      pages: ParsedPage[];
      credits: number;
      jobId: string;
    };
    if (cached.pages?.length) return cached;
  }

  const key = requireEnv("LLAMA_CLOUD_API_KEY");
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(filePath)], { type: "application/pdf" }), path.basename(filePath));
  form.append("configuration", JSON.stringify({ tier: "fast", version: "latest" }));

  const created = await fetch(`${API}/upload`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: form,
  });
  const createdJson = (await created.json()) as { id?: string; error?: { message?: string } };
  if (!created.ok || !createdJson.id) {
    throw new Error(`LlamaParse upload failed: ${created.status} ${JSON.stringify(createdJson).slice(0, 300)}`);
  }
  const jobId = createdJson.id;

  const deadline = Date.now() + 8 * 60 * 1000;
  let credits = 0;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4000));
    const res = await fetch(`${API}/${jobId}?expand=markdown,usage`, {
      headers: { authorization: `Bearer ${key}` },
    });
    const json = (await res.json()) as {
      job?: { status?: string; error_message?: string | null; usage?: { credits?: number | null } };
      markdown?: { pages?: ParsedPage[] };
    };
    const status = json.job?.status;
    if (status === "COMPLETED") {
      credits = Number(json.job?.usage?.credits ?? 0);
      const pages = (json.markdown?.pages ?? []).map((p) => ({
        page_number: Number(p.page_number),
        markdown: String(p.markdown ?? ""),
      }));
      if (pages.length === 0) throw new Error(`LlamaParse job ${jobId} completed with zero pages`);
      const result = { pages, credits, jobId };
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(result));
      return result;
    }
    if (status === "FAILED" || status === "CANCELLED") {
      throw new Error(`LlamaParse job ${jobId} ${status}: ${json.job?.error_message ?? "unknown"}`);
    }
  }
  throw new Error(`LlamaParse job ${jobId} timed out`);
}

async function ingestOne(entry: ManifestEntry): Promise<string> {
  const filePath = path.join(process.cwd(), "data", "pdfs", entry.file);
  if (!fs.existsSync(filePath)) return `${entry.ticker}: SKIPPED (missing ${filePath})`;

  const checksum = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
  const cacheFile = path.join(process.cwd(), ".eval-cache", "parse", `${entry.ticker}-${checksum.slice(0, 12)}.json`);
  const existing = await query<{ chunks: number }>(
    `select count(*)::int as chunks from filing_chunks where ticker = $1 and quarter = $2`,
    [entry.ticker, entry.quarter],
  );
  if (existing[0]?.chunks > 0 && fs.existsSync(cacheFile)) {
    return `${entry.ticker}: SKIPPED (unchanged, ${existing[0].chunks} chunks)`;
  }

  const parsed = await llamaParse(filePath, `${entry.ticker}-${checksum.slice(0, 12)}`);
  const chunks = chunkPages(parsed.pages);
  if (chunks.length === 0) throw new Error(`${entry.ticker}: parser produced no usable text`);

  const vectors = await embedDocuments(chunks.map((c) => c.content));
  if (vectors.length !== chunks.length) throw new Error(`${entry.ticker}: embedding count mismatch`);

  const client = await pool().connect();
  try {
    await client.query("begin");
    for (let i = 0; i < chunks.length; i++) {
      await client.query(
        `insert into filing_chunks
           (ticker, quarter, page_number, chunk_index, content, embedding, doc_type,
            fiscal_period, contextual_content)
         values ($1,$2,$3,$4,$5,$6::vector,'transcript',$2,$7)
         on conflict (ticker, quarter, page_number, chunk_index)
         do update set content = excluded.content, embedding = excluded.embedding,
                       doc_type = excluded.doc_type, fiscal_period = excluded.fiscal_period,
                       contextual_content = excluded.contextual_content`,
        [
          entry.ticker,
          entry.quarter,
          chunks[i].page_number,
          chunks[i].chunk_index,
          chunks[i].content,
          toPgVector(vectors[i]),
          `[${entry.company} | transcript | ${entry.quarter} | Page ${chunks[i].page_number}]\n${chunks[i].content}`,
        ],
      );
    }
    // Remove stale chunks from an earlier, longer version of the same filing.
    await client.query(
      `delete from filing_chunks where ticker = $1 and quarter = $2 and chunk_index >= $3`,
      [entry.ticker, entry.quarter, chunks.length],
    );
    // A ticker maps to one latest quarter in this corpus.
    await client.query(`delete from filing_chunks where ticker = $1 and quarter <> $2`, [
      entry.ticker,
      entry.quarter,
    ]);
    await client.query("commit");
    return `${entry.ticker}: ingested ${chunks.length} chunks from ${parsed.pages.length} pages (${parsed.credits} LlamaParse credits)`;
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  loadEnv();

  // Live-verify the embedding model and its exact dimension BEFORE the schema is
  // applied. If either changes, this fails instead of creating a mismatched column.
  const probe = await embedQuery("NiveshLens embedding dimension verification probe");
  if (probe.length !== EMBEDDING_DIM) {
    throw new Error(`Embedding dimension mismatch: model returned ${probe.length}, schema expects ${EMBEDDING_DIM}`);
  }
  console.log(`embedding verified: gemini-embedding-001 · ${probe.length} dimensions`);

  const schema = fs.readFileSync(path.join(process.cwd(), "supabase", "schema.sql"), "utf8");
  await query(schema);

  const only = process.argv[2]?.toUpperCase();
  const results: string[] = [];
  for (const entry of MANIFEST) {
    if (only && entry.ticker !== only) continue;
    try {
      results.push(await ingestOne(entry));
    } catch (err) {
      results.push(`${entry.ticker}: FAILED ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  }
  console.log(results.join("\n"));
  await pool().end();
}

main().catch(async (err) => {
  console.error(err);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
