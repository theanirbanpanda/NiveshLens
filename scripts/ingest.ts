import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadEnv, requireEnv } from "../lib/env";
import { pool, query } from "../lib/db";
import { chunkPages, type ParsedPage } from "../lib/chunk";
import { embedDocuments, toPgVector } from "../lib/embeddings";

/**
 * Ingest pipeline:
 *   PDF -> LlamaParse v2 (page-level markdown) -> page-preserving chunks ->
 *   Gemini embeddings -> Supabase pgvector.
 *
 * Idempotent: a document whose checksum already matches is skipped.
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

async function llamaParse(
  filePath: string,
  cacheKey: string,
): Promise<{ pages: ParsedPage[]; credits: number; jobId: string }> {
  // Parse output is cached by content checksum so a failed embedding run never
  // costs another LlamaParse credit.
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
  const createdJson = (await created.json()) as { id?: string; error?: { message?: string }; detail?: unknown };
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
  const filePath = path.join(process.cwd(), "corpus", entry.file);
  if (!fs.existsSync(filePath)) return `${entry.ticker}: SKIPPED (missing ${filePath})`;

  const checksum = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
  const existing = await query<{ checksum: string; chunks: number }>(
    `select d.checksum, count(c.id)::int as chunks from documents d
       left join chunks c on c.document_id = d.id
      where d.ticker = $1 group by d.checksum`,
    [entry.ticker],
  );
  if (existing[0]?.checksum === checksum && existing[0].chunks > 0) {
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
    await client.query(`delete from documents where ticker = $1`, [entry.ticker]);
    const doc = await client.query<{ id: number }>(
      `insert into documents (ticker, company, title, quarter, source_url, pages, credits, checksum)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [entry.ticker, entry.company, entry.title, entry.quarter, entry.sourceUrl, parsed.pages.length, parsed.credits, checksum],
    );
    const documentId = doc.rows[0].id;
    for (let i = 0; i < chunks.length; i++) {
      await client.query(
        `insert into chunks (document_id, ticker, page_number, chunk_index, content, embedding)
         values ($1,$2,$3,$4,$5,$6::vector)`,
        [documentId, entry.ticker, chunks[i].page_number, chunks[i].chunk_index, chunks[i].content, toPgVector(vectors[i])],
      );
    }
    await client.query("commit");
    return `${entry.ticker}: ingested ${chunks.length} chunks from ${parsed.pages.length} pages (${parsed.credits} credits)`;
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  loadEnv();
  const schema = fs.readFileSync(path.join(process.cwd(), "scripts", "schema.sql"), "utf8");
  await query(schema);

  const only = process.argv[2]?.toUpperCase();
  const manifest = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "scripts", "corpus-manifest.json"), "utf8"),
  ) as ManifestEntry[];

  const results: string[] = [];
  for (const entry of manifest) {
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
  process.exit(1);
});
