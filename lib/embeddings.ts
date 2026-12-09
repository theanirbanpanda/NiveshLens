import { requireEnv } from "./env";

/**
 * Gemini embeddings. Dimensions are pinned to 768 to match the pgvector
 * column, so a model change cannot silently break similarity search.
 */
export const EMBEDDING_DIM = 768;
const MODEL = "gemini-embedding-001";
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:batchEmbedContents`;

interface EmbedResponse {
  embeddings?: Array<{ values: number[] }>;
  error?: { message?: string };
}

function assertVector(v: number[], where: string): number[] {
  if (!Array.isArray(v) || v.length !== EMBEDDING_DIM) {
    throw new Error(`Embedding dimension mismatch (${where}): got ${v?.length}, expected ${EMBEDDING_DIM}`);
  }
  return v;
}

export async function embedDocuments(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  return embedDocumentsInner(texts);
}

async function embedDocumentsInner(texts: string[]): Promise<number[][]> {
  const key = requireEnv("GEMINI_API_KEY");
  const out: number[][] = [];

  // The batch endpoint caps at 100 requests, and the free tier allows
  // 100 embed requests per minute — so we pace batches and retry 429s using
  // the server's own retry hint instead of guessing.
  for (let i = 0; i < texts.length; i += 90) {
    const slice = texts.slice(i, i + 90);
    const json = await withEmbedLock(async () => {
      await waitForBatchSlot();
      const response = await postWithRetry<EmbedResponse>(ENDPOINT, key, {
        requests: slice.map((text) => ({
          model: `models/${MODEL}`,
          content: { parts: [{ text }] },
          taskType: "RETRIEVAL_DOCUMENT",
          outputDimensionality: EMBEDDING_DIM,
        })),
      });
      lastBatchAt = Date.now();
      return response;
    });
    if (!json.embeddings) throw new Error("Embedding response contained no vectors");
    for (const e of json.embeddings) out.push(assertVector(e.values, "document"));
    if (i + 90 < texts.length) await sleep(61_000);
  }
  return out;
}

// One chain for the whole process: an embedding call waits for the previous
// call (and its required inter-batch gap) before it starts.
let embedChain: Promise<unknown> = Promise.resolve();
let lastBatchAt = 0;
const BATCH_GAP_MS = 61_000;

async function withEmbedLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = embedChain.then(fn, fn);
  embedChain = run.catch(() => undefined);
  return run;
}

async function waitForBatchSlot(): Promise<void> {
  const wait = lastBatchAt + BATCH_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POSTs JSON and, on 429/5xx, waits as long as the server asks (max 6 tries). */
async function postWithRetry<T extends { error?: { message?: string } }>(
  url: string,
  key: string,
  body: unknown,
): Promise<T> {
  let lastError = "";
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as T;
    if (res.ok) return json;

    lastError = `${res.status} ${json.error?.message ?? ""}`;
    if (res.status !== 429 && res.status < 500) throw new Error(`Embedding failed: ${lastError}`);
    const hint = lastError.match(/retry in ([\d.]+)s/i)?.[1] ?? res.headers.get("retry-after");
    const waitMs = hint ? Math.min(Number(hint) * 1000 + 1500, 90_000) : 5000 * (attempt + 1);
    console.warn(`  embedding quota/5xx (${res.status}); waiting ${Math.round(waitMs / 1000)}s`);
    await sleep(waitMs);
  }
  throw new Error(`Embedding failed after retries: ${lastError}`);
}

export async function embedQuery(text: string): Promise<number[]> {
  return withEmbedLock(async () => {
    const key = requireEnv("GEMINI_API_KEY");
    // A query is a single request, so it does not need the 90-request batch
    // gap; it only waits for any in-flight document batch to finish.
    const json = await postWithRetry<{ embedding?: { values: number[] }; error?: { message?: string } }>(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:embedContent`,
      key,
      {
        model: `models/${MODEL}`,
        content: { parts: [{ text }] },
        taskType: "RETRIEVAL_QUERY",
        outputDimensionality: EMBEDDING_DIM,
      },
    );
    if (!json.embedding) throw new Error("Query embedding response contained no vector");
    return assertVector(json.embedding.values, "query");
  });
}

export function toPgVector(v: number[]): string {
  return `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(6) : "0")).join(",")}]`;
}
