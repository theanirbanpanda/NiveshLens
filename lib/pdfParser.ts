import fs from "node:fs";
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { requireEnv } from "./env";
import type { ParsedPage } from "./chunk";

/**
 * Tiered, page-preserving PDF extraction.
 *
 * 1. `unpdf` (PDF.js) fast path. Almost every exchange filing has a text layer.
 * 2. Quality gate: if the average page yields fewer than 150 characters, the
 *    file is treated as scanned and sent to LlamaParse OCR.
 * 3. If OCR is unavailable, out of quota, or returns nothing, the caller marks
 *    `no_filing_available`. We never ask the user to upload a PDF.
 */

const CACHE_DIR = path.join(process.cwd(), ".cache", "nivesh", "parse");
const MIN_CHARS_PER_PAGE = 150;
const API = "https://api.cloud.llamaindex.ai/api/v2/parse";

export interface ParsedPdf {
  pages: ParsedPage[];
  method: "native" | "ocr";
  totalPages: number;
  avgCharsPerPage: number;
  warnings: string[];
}

function cacheFile(ticker: string, checksum: string, method: string): string {
  return path.join(CACHE_DIR, `${ticker}-${checksum.slice(0, 16)}-${method}.json`);
}

function readCached(file: string): ParsedPdf | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as ParsedPdf;
    return parsed.pages?.length ? parsed : null;
  } catch {
    return null;
  }
}

function writeCached(file: string, value: ParsedPdf) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

async function nativeExtract(buffer: Buffer): Promise<{ pages: ParsedPage[]; totalPages: number; avg: number }> {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const pages = (text as string[]).map((markdown, i) => ({
    page_number: i + 1,
    markdown: String(markdown ?? ""),
  }));
  const chars = pages.reduce((sum, p) => sum + p.markdown.replace(/\s+/g, "").length, 0);
  const avg = pages.length > 0 ? chars / pages.length : 0;
  return { pages, totalPages, avg };
}

async function llamaOcr(
  buffer: Buffer,
  ticker: string,
  checksum: string,
): Promise<ParsedPdf | null> {
  const cached = readCached(cacheFile(ticker, checksum, "ocr"));
  if (cached) return cached;

  const key = requireEnv("LLAMA_CLOUD_API_KEY");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(buffer)], { type: "application/pdf" }), `${ticker}.pdf`);
  form.append(
    "configuration",
    JSON.stringify({ tier: process.env.LLAMA_PARSE_TIER || "agentic", version: "latest" }),
  );

  const created = await fetch(`${API}/upload`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: form,
  });
  const createdJson = (await created.json()) as { id?: string; error?: { message?: string } };
  if (!created.ok || !createdJson.id) {
    throw new Error(`LlamaParse upload failed: ${created.status} ${JSON.stringify(createdJson).slice(0, 200)}`);
  }

  const deadline = Date.now() + 8 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 4000));
    const res = await fetch(`${API}/${createdJson.id}?expand=markdown,usage`, {
      headers: { authorization: `Bearer ${key}` },
    });
    const json = (await res.json()) as {
      job?: { status?: string; error_message?: string | null };
      markdown?: { pages?: Array<{ page_number: number; markdown: string }> };
    };
    const status = json.job?.status;
    if (status === "COMPLETED") {
      const pages = (json.markdown?.pages ?? []).map((p) => ({
        page_number: Number(p.page_number),
        markdown: String(p.markdown ?? ""),
      }));
      if (pages.length === 0) throw new Error("LlamaParse completed with zero pages");
      const chars = pages.reduce((sum, p) => sum + p.markdown.replace(/\s+/g, "").length, 0);
      const value: ParsedPdf = {
        pages,
        method: "ocr",
        totalPages: pages.length,
        avgCharsPerPage: Math.round(chars / pages.length),
        warnings: [],
      };
      writeCached(cacheFile(ticker, checksum, "ocr"), value);
      return value;
    }
    if (status === "FAILED" || status === "CANCELLED") {
      throw new Error(`LlamaParse ${status}: ${json.job?.error_message ?? "unknown"}`);
    }
  }
  throw new Error("LlamaParse timed out");
}

export async function parsePdf(
  buffer: Buffer,
  ticker: string,
  checksum: string,
): Promise<ParsedPdf | null> {
  const warnings: string[] = [];

  try {
    const native = await nativeExtract(buffer);
    if (native.avg >= MIN_CHARS_PER_PAGE && native.pages.length > 0) {
      return {
        pages: native.pages,
        method: "native",
        totalPages: native.totalPages,
        avgCharsPerPage: Math.round(native.avg),
        warnings,
      };
    }
    warnings.push(
      `Native text layer averaged ${Math.round(native.avg)} chars/page (< ${MIN_CHARS_PER_PAGE}); routing to OCR.`,
    );
  } catch (err) {
    warnings.push(`Native PDF parse failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const ocr = await llamaOcr(buffer, ticker, checksum);
    if (ocr) return { ...ocr, warnings };
  } catch (err) {
    warnings.push(`OCR failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  return null;
}
