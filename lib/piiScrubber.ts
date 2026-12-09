/**
 * PII scrubber.
 *
 * Applied before any prompt is sent to Gemini (and, defensively, to every
 * provider). It removes identifiers and exact rupee amounts and returns counts
 * so telemetry can prove that redaction actually happened.
 *
 * This is a deterministic regex layer, not a guarantee. It is deliberately
 * aggressive: a false positive costs a little context, a false negative leaks a
 * client identifier.
 */

export interface ScrubResult {
  text: string;
  counts: Record<string, number>;
  redacted: boolean;
}

interface Rule {
  name: string;
  re: RegExp;
  replace: string | ((match: string, ...groups: string[]) => string);
}

const RULES: Rule[] = [
  // PAN: five letters, four digits, one letter (e.g. ABCDE1234F).
  { name: "pan", re: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, replace: "[PAN_REDACTED]" },
  // Aadhaar: 12 digits, optionally grouped.
  { name: "aadhaar", re: /\b\d{4}\s?\d{4}\s?\d{4}\b/g, replace: "[AADHAAR_REDACTED]" },
  // Email.
  {
    name: "email",
    re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    replace: "[EMAIL_REDACTED]",
  },
  // Indian mobile numbers.
  { name: "phone", re: /(?:\+91[\s-]?)?\b[6-9]\d{9}\b/g, replace: "[PHONE_REDACTED]" },
  // Broker client IDs such as MMV507, AB12345. ISINs and fiscal labels are
  // excluded so public filing text is not mangled.
  {
    name: "client_id",
    re: /\b(?!INE|INF|ISIN|FY|Q[1-4])[A-Z]{2,5}\d{3,7}\b/g,
    replace: "[CLIENT_ID_REDACTED]",
  },
  // Explicit rupee amounts, including Indian digit grouping.
  {
    name: "rupee_amount",
    re: /(?:₹|Rs\.?|INR)\s*[\d][\d,]*(?:\.\d+)?(?:\s*(?:lakh|lakhs|crore|crores|cr|l|k|mn|million))?/gi,
    replace: "[AMOUNT_REDACTED]",
  },
  // Bare Indian lakh-grouped amounts (9,50,000; 6,21,256.10) are net-worth
  // fragments even without a currency symbol. Requiring at least one 2-digit
  // group avoids mangling ordinary metrics such as "1,450 bps".
  {
    name: "amount",
    re: /\b\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?\b/g,
    replace: "[AMOUNT_REDACTED]",
  },
];

export function scrubPII(input: string): ScrubResult {
  const counts: Record<string, number> = {};
  const scrubSegment = (segment: string): string => {
    let text = segment;
    for (const rule of RULES) {
      text = text.replace(rule.re, (...args) => {
        counts[rule.name] = (counts[rule.name] ?? 0) + 1;
        return typeof rule.replace === "function"
          ? rule.replace(...(args as [string, ...string[]]))
          : rule.replace;
      });
    }
    return text;
  };

  // Public filing evidence is quoted verbatim and must keep its numbers: a
  // redacted "₹30" would make a perfectly good quote fail verbatim
  // verification. Only text outside the untrusted-evidence boundary is
  // scrubbed.
  const parts = input.split(/(<untrusted_filing_evidence[\s\S]*?<\/untrusted_filing_evidence>)/gi);
  const text = parts
    .map((part) => (/^<untrusted_filing_evidence/i.test(part) ? part : scrubSegment(part)))
    .join("");

  return { text, counts, redacted: Object.keys(counts).length > 0 };
}

/**
 * Replace exact amounts with their portfolio weight where a conversion map is
 * available. The model then reasons over percentages, never net worth.
 */
export function scrubWithWeights(
  input: string,
  weights: Array<{ amount: number; weightPct: number }>,
): ScrubResult {
  let text = input;
  const counts: Record<string, number> = {};
  for (const { amount, weightPct } of weights) {
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const formatted = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(amount);
    const patterns = [`₹${formatted}`, `₹ ${formatted}`, `Rs. ${formatted}`, `Rs ${formatted}`, formatted];
    for (const p of patterns) {
      if (text.includes(p)) {
        text = text.split(p).join(`${weightPct.toFixed(2)}% of portfolio`);
        counts.rupee_amount = (counts.rupee_amount ?? 0) + 1;
      }
    }
  }
  const remainder = scrubPII(text);
  for (const [k, v] of Object.entries(remainder.counts)) counts[k] = (counts[k] ?? 0) + v;
  return { text: remainder.text, counts, redacted: Object.keys(counts).length > 0 };
}

export function containsPII(input: string): boolean {
  return scrubPII(input).redacted;
}
