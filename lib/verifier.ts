/**
 * Post-generation verification gate.
 *
 * Runs deterministically after every model completion, before the answer is
 * shown. Two checks, both cheap (~5 ms on a few KB):
 *
 *   1. Citation integrity — every inline marker must resolve to a retrieved
 *      chunk (doc id + page, ticker + page, or page). Unresolved markers are
 *      citation drift and fail the gate.
 *   2. Numeric integrity — every number carrying a unit (₹, %, Cr, L, Mn, bps,
 *      x) must appear in the retrieved evidence or in the verified computed
 *      JSON, within a 0.5% relative tolerance. Anything else is surfaced as
 *      unverified, never silently accepted.
 *
 * The gate never rewrites an answer. It labels it.
 */

export interface CitationRef {
  pageNumber: number;
  docId?: string;
  ticker?: string;
}

export interface UnverifiedClaim {
  claim: string;
  reason: "citation_drift" | "number_not_in_evidence" | "number_outside_tolerance";
  expected?: string;
}

export interface VerificationResult {
  passed: boolean;
  verified_claims: number;
  unverified_claims: UnverifiedClaim[];
  citations_checked: number;
  citations_invalid: string[];
  tolerance_pct: number;
}

interface NumericToken {
  raw: string;
  value: number;
  kind: "currency" | "percent" | "multiple";
}

const UNIT_SCALE: Record<string, number> = {
  "": 1,
  k: 1e3,
  thousand: 1e3,
  l: 1e5,
  lakh: 1e5,
  lakhs: 1e5,
  mn: 1e6,
  million: 1e6,
  millions: 1e6,
  cr: 1e7,
  crore: 1e7,
  crores: 1e7,
  bps: 0.01,
  bp: 0.01,
  "%": 1,
  percent: 1,
  pct: 1,
  x: 1,
  "×": 1,
};

const CURRENCY_RE =
  /(?:₹|Rs\.?|INR)\s*([\d][\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|l|mn|million|millions|cr|crores?)?/gi;
const SUFFIX_RE =
  /([\d][\d,]*(?:\.\d+)?)\s*(%|percent|pct|bps|bp|x|×|cr|crores?|lakhs?|l|mn|million|millions|k|thousand)(?![A-Za-z])/gi;

function parseNumber(raw: string): number {
  return Number(raw.replace(/,/g, ""));
}

function kindFor(unit: string): NumericToken["kind"] {
  const u = unit.toLowerCase();
  if (u === "%" || u === "percent" || u === "pct" || u === "bps" || u === "bp") return "percent";
  if (u === "x" || u === "×") return "multiple";
  return "currency";
}

function scaleFor(unit: string): number {
  return UNIT_SCALE[unit.toLowerCase()] ?? 1;
}

function extractNumbers(text: string): NumericToken[] {
  const out: NumericToken[] = [];
  // Remove citation markers first: page numbers are not financial claims.
  const clean = text.replace(/\[[^\]]{1,80}\]/g, " ");
  for (const m of clean.matchAll(CURRENCY_RE)) {
    const n = parseNumber(m[1]);
    if (!Number.isFinite(n)) continue;
    out.push({ raw: m[0].trim(), value: n * scaleFor(m[2] ?? ""), kind: "currency" });
  }
  for (const m of clean.matchAll(SUFFIX_RE)) {
    const n = parseNumber(m[1]);
    if (!Number.isFinite(n)) continue;
    out.push({ raw: m[0].trim(), value: n * scaleFor(m[2]), kind: kindFor(m[2]) });
  }
  return out;
}

function within(a: number, b: number, tolerance: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (a === b) return true;
  const base = Math.max(Math.abs(a), Math.abs(b), 1e-9);
  return Math.abs(a - b) / base <= tolerance;
}

function computedNumbers(computed: Record<string, unknown> | undefined): NumericToken[] {
  if (!computed) return [];
  const out: NumericToken[] = [];
  const walk = (value: unknown, key: string) => {
    if (typeof value === "number" && Number.isFinite(value)) {
      const isPct = /pct|percent|bps|margin|weight|yield/i.test(key);
      out.push({ raw: String(value), value, kind: isPct ? "percent" : "currency" });
    } else if (Array.isArray(value)) {
      for (const v of value) walk(v, key);
    } else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(v, k);
    }
  };
  for (const [k, v] of Object.entries(computed)) walk(v, k);
  return out;
}

const CITATION_PATTERNS: Array<{
  re: RegExp;
  make: (m: RegExpMatchArray) => { ticker?: string; docId?: string; page: number };
}> = [
  // [TICKER · Page 12] / [TICKER • Page 12]
  {
    re: /\[([A-Z0-9&-]+)\s*[·•]\s*Page\s*(\d+)\]/gi,
    make: (m) => ({ ticker: m[1].toUpperCase(), page: Number(m[2]) }),
  },
  // [DocID:Page] / [DOC-1:12]
  {
    re: /\[([A-Za-z0-9._:/-]+):(\d+)\]/g,
    make: (m) => ({ docId: m[1], page: Number(m[2]) }),
  },
  // [Page 12]
  {
    re: /\[Page\s*(\d+)\]/gi,
    make: (m) => ({ page: Number(m[1]) }),
  },
];

export function verifyGeneratedText(opts: {
  answer: string;
  citations?: CitationRef[];
  evidence: string;
  computed?: Record<string, unknown>;
  tolerance?: number;
}): VerificationResult {
  const tolerance = opts.tolerance ?? 0.005;
  const citations = opts.citations ?? [];

  // ── 1. Citation integrity ────────────────────────────────────────────────
  const invalid: string[] = [];
  let checked = 0;
  for (const pattern of CITATION_PATTERNS) {
    for (const m of opts.answer.matchAll(pattern.re)) {
      // [DocID:Page] also matches ISO timestamps; require a plausible page.
      const ref = pattern.make(m);
      if (!Number.isInteger(ref.page) || ref.page < 1 || ref.page > 500) continue;
      checked++;
      const ok = citations.some((c) => {
        if (c.pageNumber !== ref.page) return false;
        if (ref.ticker && c.ticker && c.ticker.toUpperCase() !== ref.ticker) return false;
        if (ref.docId && c.docId && c.docId !== ref.docId) return false;
        if (ref.ticker && !c.ticker) return false;
        if (ref.docId && !c.docId) return false;
        return true;
      });
      if (!ok) invalid.push(m[0]);
    }
  }

  // ── 2. Numeric integrity ─────────────────────────────────────────────────
  const claimTokens = extractNumbers(opts.answer);
  const evidenceTokens = [...extractNumbers(opts.evidence), ...computedNumbers(opts.computed)];
  const unverified: UnverifiedClaim[] = [];

  let verifiedClaims = 0;
  for (const token of claimTokens) {
    const candidates = evidenceTokens.filter((e) => e.kind === token.kind);
    if (candidates.some((e) => within(token.value, e.value, tolerance))) {
      verifiedClaims++;
      continue;
    }
    const near = candidates.find(
      (e) => Math.abs(token.value - e.value) / Math.max(Math.abs(e.value), 1e-9) <= 0.1,
    );
    unverified.push({
      claim: token.raw,
      reason: near ? "number_outside_tolerance" : "number_not_in_evidence",
      expected: near?.raw,
    });
  }

  for (const marker of invalid) {
    unverified.push({ claim: marker, reason: "citation_drift" });
  }

  return {
    passed: unverified.length === 0,
    verified_claims: verifiedClaims,
    unverified_claims: unverified,
    citations_checked: checked,
    citations_invalid: invalid,
    tolerance_pct: tolerance * 100,
  };
}

/** Compact label used by API responses and the eval harness. */
export function verifierStatus(result: VerificationResult): "passed" | "flagged" {
  return result.passed ? "passed" : "flagged";
}
