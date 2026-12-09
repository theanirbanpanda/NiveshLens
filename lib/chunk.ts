/**
 * Page-preserving chunker.
 *
 * A chunk NEVER spans a page boundary: that is what lets us promise an exact
 * page number for every quote. If we merged pages we could not.
 *
 * Sizing follows the Phase 1 brief of ~800 tokens with ~100 tokens overlap,
 * using the standard 4-characters-per-token approximation (3200 / 400 chars).
 */

export interface ParsedPage {
  page_number: number;
  markdown: string;
}

export interface Chunk {
  page_number: number;
  chunk_index: number;
  content: string;
}

const TARGET = 3200;
const HARD_MAX = 4000;
const OVERLAP = 400;
const MIN_CHUNK = 200;

function clean(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function chunkPages(pages: ParsedPage[]): Chunk[] {
  const chunks: Chunk[] = [];
  let index = 0;

  for (const page of pages) {
    const text = clean(page.markdown ?? "");
    if (text.length < MIN_CHUNK) continue;

    let start = 0;
    while (start < text.length) {
      let end = Math.min(start + TARGET, text.length);
      if (end < text.length) {
        // Prefer a sentence end, then a line break, then a space.
        const window = text.slice(start, Math.min(start + HARD_MAX, text.length));
        const sentence = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "), window.lastIndexOf("! "));
        const line = window.lastIndexOf("\n");
        const space = window.lastIndexOf(" ");
        const cut = sentence > TARGET * 0.5 ? sentence + 1 : line > TARGET * 0.5 ? line : space > 0 ? space : window.length;
        end = start + cut;
      }
      const piece = text.slice(start, end).trim();
      if (piece.length >= MIN_CHUNK) {
        chunks.push({ page_number: page.page_number, chunk_index: index++, content: piece });
      }
      if (end >= text.length) break;
      start = Math.max(end - OVERLAP, start + 1);
    }
  }
  return chunks;
}
