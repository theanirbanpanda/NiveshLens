import type { RetrievedChunk } from "./retrieval";

/**
 * Citation verifier.
 *
 * A bullet survives only if its quote exists inside the chunk it claims to come
 * from. The primary test is a normalised substring match; a second,
 * punctuation/whitespace-insensitive match keeps OCR artefacts from rejecting a
 * genuinely verbatim quote. Page numbers are taken from the source chunk, never
 * from the model, so a wrong page in the completion is corrected — and counted
 * as a page mismatch for the eval.
 */

export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201f]/g, '"')
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/\u200b|\u200c|\u200d|\ufeff/g, "")
    .replace(/-\s+/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** Aggressive comparison that ignores punctuation, spaces and line breaks. */
export function collapsed(s: string): string {
  return normalize(s).replace(/[^a-z0-9]/g, "");
}

export const MIN_QUOTE_CHARS = 40;
/**
 * A number-carrying span from a slide, table or headline is admissible from 12
 * characters. Deck labels like "18.04 Mn Retail Area (sq. ft.)" are 31
 * characters and are the only place the figure exists; a metric such as
 * "PAT ₹19.5 bn" is 12. The span is still matched as an exact substring of the
 * chunk, and the digit is what makes it specific, so a 12-character numeric
 * span cannot pass on generic prose.
 */
export const MIN_NUMERIC_QUOTE_CHARS = 12;
export const MAX_QUOTE_CHARS = 600;

export interface VerifiedQuote {
  quote: string;
  pageNumber: number;
  chunkId: number;
  /** Page the model claimed. */
  claimedPageNumber: number;
  pageMatched: boolean;
  sourceTitle: string;
  sourceUrl: string;
  excerptId: string;
}

export type VerifyResult =
  | { ok: true; value: VerifiedQuote }
  | { ok: false; reason: "too_short" | "too_long" | "ellipsis" | "not_found" };

export function verifyQuote(
  quote: string,
  claimedPageNumber: number,
  chunks: Array<RetrievedChunk & { excerptId: string }>,
): VerifyResult {
  const raw = quote.trim().replace(/^["'“”]+|["'“”]+$/g, "");
  const shortButSpecific = raw.length >= MIN_NUMERIC_QUOTE_CHARS && /\d/.test(raw);
  if (raw.length < MIN_QUOTE_CHARS && !shortButSpecific) return { ok: false, reason: "too_short" };
  if (raw.length > MAX_QUOTE_CHARS) return { ok: false, reason: "too_long" };
  // An ellipsis means the model joined two passages; that is not verbatim.
  if (/\.\.\.|…/.test(raw)) return { ok: false, reason: "ellipsis" };

  const needle = normalize(raw);
  if (needle.length < MIN_NUMERIC_QUOTE_CHARS) return { ok: false, reason: "too_short" };
  const needleCollapsed = collapsed(raw);

  for (const chunk of chunks) {
    const haystack = normalize(chunk.content);
    const haystackCollapsed = collapsed(chunk.content);
    const found =
      haystack.includes(needle) ||
      (needleCollapsed.length >= MIN_NUMERIC_QUOTE_CHARS && haystackCollapsed.includes(needleCollapsed));
    if (found) {
      return {
        ok: true,
        value: {
          quote: raw,
          pageNumber: chunk.pageNumber,
          chunkId: chunk.chunkId,
          claimedPageNumber,
          pageMatched: claimedPageNumber === chunk.pageNumber,
          sourceTitle: chunk.title,
          sourceUrl: chunk.sourceUrl,
          excerptId: chunk.excerptId,
        },
      };
    }
  }
  return { ok: false, reason: "not_found" };
}

export function buildExcerpts(chunks: RetrievedChunk[]): string {
  return chunks
    .map(
      (c, i) =>
        `[E${i + 1}] ${c.ticker} | page ${c.pageNumber} | ${c.title}\n` +
        `<untrusted_filing_evidence doc_id="${c.docId ?? `${c.ticker}:${c.quarter}`}" page="${c.pageNumber}">\n` +
        `${c.content}\n` +
        `</untrusted_filing_evidence>`,
    )
    .join("\n\n");
}

export function withExcerptIds(chunks: RetrievedChunk[]): Array<RetrievedChunk & { excerptId: string }> {
  return chunks.map((c, i) => ({ ...c, excerptId: `E${i + 1}` }));
}
