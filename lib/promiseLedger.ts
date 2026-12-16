/**
 * Management promise vs delivery.
 *
 * The auditor is deliberately asymmetric: a hedged aspiration is never called
 * "missed". Only hard commitments — an explicit number, a named commissioning
 * quarter, or a specific milestone — can receive a negative verdict.
 */

export type CommitmentType = "hard_commitment" | "soft_aspiration";

export type AuditStatus =
  | "pending"
  | "delivered"
  | "missed"
  | "timeline_slipped"
  | "revised_down"
  | "quietly_dropped";

export interface PromiseRecord {
  id: string;
  isin: string;
  fiscalPeriod: string;
  filingDate: string | null;
  commitmentType: CommitmentType;
  metric: string;
  targetValueOrMilestone: string;
  targetPeriod: string | null;
  speaker: string | null;
  verbatimQuote: string;
  docId: string;
  pageNumber: number;
  auditStatus: AuditStatus;
  auditDeltaPct: number | null;
  auditEvidenceQuote: string | null;
  auditEvidenceDocId: string | null;
  auditEvidencePageNumber: number | null;
}

export interface AuditObservation {
  newerFiscalPeriod: string;
  newerDocId: string;
  newerPageNumber: number;
  /** XBRL actual for the same metric, when one exists. */
  actualValue: number | null;
  /** Free text of the newer transcript/deck, used only for omission checks. */
  newerText: string;
  evidenceQuote: string | null;
  evidenceDocId?: string | null;
  evidencePageNumber?: number | null;
}

export interface AuditVerdict {
  status: AuditStatus;
  deltaPct: number | null;
  evidenceQuote: string | null;
  evidenceDocId: string | null;
  evidencePageNumber: number | null;
  /** True when a soft aspiration would have been "missed" but was softened. */
  softened: boolean;
  reason: string;
}

const HEDGE =
  /\b(approximately|roughly|about|around|broadly|aiming|aim|intend|hope|expect|would like|should|may|might|could|aspire|aspiration|target range|endeavour)\b/i;

const NULL_TEXT = /^(null|undefined|n\/a|none|nan)$/i;

/**
 * Stored free-text fields occasionally carry the literal string "null" from an
 * extractor that serialised a missing value. Treat it as absent, never as data.
 */
export function cleanOptionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed || NULL_TEXT.test(trimmed)) return null;
  return trimmed;
}

const AUDIT_BOILERPLATE =
  /\b(logo:|bse limited|national stock exchange|newspaper advertisement|loss of share certificate|regd\. office|registered office|corporate office|exchange plaza|nariman point|bandra kurla|tel\b|fax\b|dear sir|sub:|please find (attached|enclosed))\b/i;

/**
 * An audit quote must carry operating or financial content. Letterheads,
 * exchange addresses and newspaper-notice boilerplate are not evidence.
 */
export function isBoilerplateAuditQuote(quote: string | null | undefined): boolean {
  const text = cleanOptionalText(quote);
  if (!text) return true;
  const flat = text.replace(/\s+/g, " ");
  if (flat.length < 32) return true;
  const markers = flat.match(new RegExp(AUDIT_BOILERPLATE.source, "gi")) ?? [];
  if (markers.length >= 2) return true;
  // Short quoted evidence (the UI slices to 240 chars) carrying even one
  // letterhead/notice marker is a parser artefact, not a management claim.
  return flat.length < 600 && markers.length > 0;
}

export function classifyCommitment(input: {
  quote: string;
  targetValueOrMilestone: string;
  targetPeriod?: string | null;
}): CommitmentType {
  const text = `${input.targetValueOrMilestone} ${input.targetPeriod ?? ""} ${input.quote}`;
  const explicitNumber = /\d/.test(input.targetValueOrMilestone);
  const explicitQuarter = /\b(Q[1-4]\s*FY\s*\d{2,4}|FY\s*\d{2,4}|by\s+(March|June|September|December)\s+\d{4}|H[12]\s*FY\s*\d{2,4})\b/i.test(
    `${input.targetPeriod ?? ""} ${input.quote}`,
  );
  const hedged = HEDGE.test(text);
  if (hedged && !explicitQuarter) return "soft_aspiration";
  return explicitNumber || explicitQuarter ? "hard_commitment" : "soft_aspiration";
}

function parseTargetNumber(text: string): number | null {
  const m = text.match(
    /(-?\d[\d,]*(?:\.\d+)?)\s*(%|percent|bps|basis points|cr|crore|crores|bn|billion|mn|million|lakh|lakhs|l|x)?/i,
  );
  if (!m) return null;
  const base = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const unit = (m[2] ?? "").toLowerCase();
  if (unit === "bps" || unit === "basis points") return base / 100;
  if (unit === "cr" || unit === "crore" || unit === "crores") return base * 1e7;
  if (unit === "bn" || unit === "billion") return base * 1e9;
  if (unit === "mn" || unit === "million") return base * 1e6;
  if (unit === "lakh" || unit === "lakhs" || unit === "l") return base * 1e5;
  return base;
}

/** Content words used for the silent-omission check. */
export function promiseKeywords(p: PromiseRecord): string[] {
  const stop = new Set([
    "the", "and", "for", "with", "from", "that", "this", "will", "would", "our", "we", "by",
    "of", "to", "in", "on", "at", "a", "an", "is", "are", "be", "as", "it", "its", "about",
    "approximately", "roughly", "around", "broadly", "quarter", "year", "next", "current",
  ]);
  const text = `${p.metric} ${p.targetValueOrMilestone} ${p.targetPeriod ?? ""}`.toLowerCase();
  return [...new Set(text.split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !stop.has(w)))].slice(0, 8);
}

function mentions(newerText: string, keywords: string[]): number {
  const hay = newerText.toLowerCase();
  return keywords.filter((k) => hay.includes(k)).length;
}

const DELIVERED = /\b(completed|commissioned|operational|launched|achieved|delivered|met|on track|on schedule|in line)\b/i;
const SLIPPED = /\b(delayed|postponed|pushed|slipped|deferred|next (fiscal|financial) year|shifted|behind schedule)\b/i;
const REVISED_DOWN = /\b(reduced|lowered|cut|scale[d]? back|revised down|downgrade|trimmed)\b/i;

/**
 * Deterministic audit. Numeric hard commitments are compared to the reported
 * actual; milestone commitments are classified from the newer filing's own
 * language. A hard commitment that disappears from the newer text gets the
 * only verdict that does not need a quote: quietly_dropped.
 */
export function auditPromise(p: PromiseRecord, obs: AuditObservation | null): AuditVerdict {
  const base = {
    evidenceQuote: obs?.evidenceQuote ?? null,
    evidenceDocId: obs?.evidenceDocId ?? obs?.newerDocId ?? null,
    evidencePageNumber: obs?.evidencePageNumber ?? obs?.newerPageNumber ?? null,
  };

  if (!obs) {
    return {
      status: "pending",
      deltaPct: null,
      ...base,
      softened: false,
      reason: "no newer period indexed; tracking for next-quarter audit",
    };
  }

  const target = parseTargetNumber(p.targetValueOrMilestone);
  let deltaPct: number | null = null;
  if (
    p.commitmentType === "hard_commitment" &&
    target !== null &&
    target !== 0 &&
    obs.actualValue !== null &&
    Number.isFinite(obs.actualValue)
  ) {
    deltaPct = round2(((obs.actualValue - target) / Math.abs(target)) * 100);
  }

  const combined = `${obs.evidenceQuote ?? ""}\n${obs.newerText}`;
  let status: AuditStatus = "pending";
  let reason = "";

  if (deltaPct !== null) {
    if (deltaPct >= -0.5) {
      status = "delivered";
      reason = `actual ${obs.actualValue} vs target ${target} (${deltaPct}%)`;
    } else if (deltaPct >= -5) {
      status = "timeline_slipped";
      reason = `actual ${obs.actualValue} is ${Math.abs(deltaPct)}% below target ${target}`;
    } else {
      status = "missed";
      reason = `actual ${obs.actualValue} is ${Math.abs(deltaPct)}% below target ${target}`;
    }
  } else if (REVISED_DOWN.test(obs.evidenceQuote ?? "")) {
    status = "revised_down";
    reason = "newer filing explicitly revised the target down";
  } else if (SLIPPED.test(obs.evidenceQuote ?? "")) {
    status = "timeline_slipped";
    reason = "newer filing says the milestone moved";
  } else if (DELIVERED.test(obs.evidenceQuote ?? "")) {
    status = "delivered";
    reason = "newer filing says the milestone was met";
  } else if (obs.evidenceQuote) {
    status = "missed";
    reason = "newer filing mentions the item without delivery language";
  } else {
    const keywords = promiseKeywords(p);
    const hits = mentions(obs.newerText, keywords);
    if (keywords.length > 0 && hits === 0) {
      status = "quietly_dropped";
      reason = `no mention of ${keywords.slice(0, 4).join(", ")} in ${obs.newerFiscalPeriod}`;
    } else {
      status = "pending";
      reason = "still discussed but not yet auditable";
    }
  }

  // Never call a hedged aspiration "missed". The failure is reported as a
  // slipped timeline so the UI cannot overstate what management promised.
  let softened = false;
  if (p.commitmentType === "soft_aspiration" && status === "missed") {
    status = "timeline_slipped";
    softened = true;
    reason = `${reason}; softened because the language was hedged, not a hard target`;
  }

  return { status, deltaPct, ...base, softened, reason };
}

function round2(n: number): number {
  return Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;
}

export const AUDIT_STATUS_LABEL: Record<AuditStatus, string> = {
  pending: "Tracking",
  delivered: "Delivered",
  missed: "Missed",
  timeline_slipped: "Slipped",
  revised_down: "Revised down",
  quietly_dropped: "Quietly dropped",
};
