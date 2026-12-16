import { query } from "./db";
import {
  AUDIT_STATUS_LABEL,
  cleanOptionalText,
  isBoilerplateAuditQuote,
  type AuditStatus,
  type PromiseRecord,
} from "./promiseLedger";

interface PromiseRow {
  id: string;
  isin: string;
  fiscal_period: string;
  filing_date: string | null;
  commitment_type: "hard_commitment" | "soft_aspiration";
  metric: string;
  target_value_or_milestone: string;
  target_period: string | null;
  speaker: string | null;
  verbatim_quote: string;
  doc_id: string;
  page_number: number;
  audit_status: AuditStatus;
  audit_delta_pct: string | null;
  audit_evidence_quote: string | null;
  audit_evidence_doc_id: string | null;
  audit_evidence_page_number: number | null;
}

const round2 = (n: number) => Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;

export interface PromiseLedgerGroup {
  symbol: string;
  isin: string;
  promises: PromiseRecord[];
  counts: Record<AuditStatus, number>;
  hardCount: number;
  softCount: number;
  trackingLabel: string | null;
}

export interface PromiseLedgerPayload {
  groups: PromiseLedgerGroup[];
  totals: {
    promises: number;
    hard: number;
    soft: number;
    pending: number;
    delivered: number;
    missed: number;
    slipped: number;
    revisedDown: number;
    quietlyDropped: number;
    audited: number;
    deliveryRatePct: number | null;
  };
  labels: typeof AUDIT_STATUS_LABEL;
  emptyState: string | null;
}

/**
 * Verbatim management commitments and their audit status. A single-quarter IPO
 * is shown as "Tracking for next quarter audit", never as delivered or missed.
 * Pure Postgres read; the MCP tool and the UI route share this function.
 */
export async function loadPromiseLedger(
  holdings: Array<{ symbol: string; isin: string }>,
): Promise<PromiseLedgerPayload> {
  const isins = [...new Set(holdings.map((h) => h.isin))];

  const rows = await query<PromiseRow>(
    `select id, isin, fiscal_period, filing_date::text as filing_date,
            commitment_type, metric, target_value_or_milestone, target_period,
            speaker, verbatim_quote, doc_id, page_number, audit_status,
            audit_delta_pct::text as audit_delta_pct, audit_evidence_quote,
            audit_evidence_doc_id, audit_evidence_page_number
       from management_promises
      where isin = any($1::text[])
      order by isin, fiscal_period, page_number, commitment_type`,
    [isins],
  );

  const byIsin = new Map<string, PromiseRecord[]>();
  for (const r of rows) {
    const auditQuote = isBoilerplateAuditQuote(r.audit_evidence_quote) ? null : r.audit_evidence_quote;
    const record: PromiseRecord = {
      id: r.id,
      isin: r.isin,
      fiscalPeriod: r.fiscal_period,
      filingDate: r.filing_date,
      commitmentType: r.commitment_type,
      metric: cleanOptionalText(r.metric) ?? "Unspecified metric",
      targetValueOrMilestone: cleanOptionalText(r.target_value_or_milestone) ?? "Not stated",
      targetPeriod: cleanOptionalText(r.target_period),
      speaker: cleanOptionalText(r.speaker),
      verbatimQuote: cleanOptionalText(r.verbatim_quote) ?? "",
      docId: r.doc_id,
      pageNumber: Number(r.page_number),
      auditStatus: r.audit_status,
      auditDeltaPct: r.audit_delta_pct === null ? null : Number(r.audit_delta_pct),
      auditEvidenceQuote: auditQuote,
      auditEvidenceDocId: auditQuote === null ? null : r.audit_evidence_doc_id,
      auditEvidencePageNumber: auditQuote === null ? null : r.audit_evidence_page_number,
    };
    const list = byIsin.get(r.isin) ?? [];
    list.push(record);
    byIsin.set(r.isin, list);
  }

  const groups: PromiseLedgerGroup[] = holdings
    .filter((h, i, all) => all.findIndex((x) => x.isin === h.isin) === i)
    .map((h) => {
      const promises = byIsin.get(h.isin) ?? [];
      const counts: Record<AuditStatus, number> = {
        pending: 0,
        delivered: 0,
        missed: 0,
        timeline_slipped: 0,
        revised_down: 0,
        quietly_dropped: 0,
      };
      for (const p of promises) counts[p.auditStatus] += 1;
      const hard = promises.filter((p) => p.commitmentType === "hard_commitment").length;
      return {
        symbol: h.symbol,
        isin: h.isin,
        promises,
        counts,
        hardCount: hard,
        softCount: promises.length - hard,
        trackingLabel:
          promises.length > 0 && promises.every((p) => p.auditStatus === "pending")
            ? "Tracking for next quarter audit"
            : null,
      };
    });

  const totals = groups.reduce(
    (acc, g) => {
      acc.promises += g.promises.length;
      acc.hard += g.hardCount;
      acc.soft += g.softCount;
      acc.pending += g.counts.pending;
      acc.delivered += g.counts.delivered;
      acc.missed += g.counts.missed;
      acc.slipped += g.counts.timeline_slipped;
      acc.revisedDown += g.counts.revised_down;
      acc.quietlyDropped += g.counts.quietly_dropped;
      return acc;
    },
    {
      promises: 0,
      hard: 0,
      soft: 0,
      pending: 0,
      delivered: 0,
      missed: 0,
      slipped: 0,
      revisedDown: 0,
      quietlyDropped: 0,
      audited: 0,
      deliveryRatePct: null as number | null,
    },
  );

  const audited = totals.promises - totals.pending;
  totals.audited = audited;
  totals.deliveryRatePct = audited > 0 ? round2((totals.delivered / audited) * 100) : null;

  return {
    groups,
    totals,
    labels: AUDIT_STATUS_LABEL,
    emptyState:
      rows.length === 0
        ? "No forward-looking management statements are stored for these holdings yet."
        : null,
  };
}
