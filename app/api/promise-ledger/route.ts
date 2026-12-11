import { NextResponse } from "next/server";
import { isDatabaseUnavailable, query } from "@/lib/db";
import { AUDIT_STATUS_LABEL, type AuditStatus, type PromiseRecord } from "@/lib/promiseLedger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  holdings?: Array<{ symbol?: string; isin?: string }>;
}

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

/**
 * POST /api/promise-ledger — verbatim management commitments and their audit
 * status. A single-quarter IPO is shown as "Tracking for next quarter audit",
 * never as delivered or missed.
 */
export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Send JSON with a holdings array." }, { status: 400 });
  }
  const holdings = (Array.isArray(body.holdings) ? body.holdings : [])
    .map((h) => ({ symbol: String(h.symbol ?? "").toUpperCase(), isin: String(h.isin ?? "").toUpperCase() }))
    .filter((h) => h.isin);
  if (holdings.length === 0) {
    return NextResponse.json({ error: "No holdings with an ISIN were sent." }, { status: 400 });
  }
  const isins = [...new Set(holdings.map((h) => h.isin))];

  try {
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
      const record: PromiseRecord = {
        id: r.id,
        isin: r.isin,
        fiscalPeriod: r.fiscal_period,
        filingDate: r.filing_date,
        commitmentType: r.commitment_type,
        metric: r.metric,
        targetValueOrMilestone: r.target_value_or_milestone,
        targetPeriod: r.target_period,
        speaker: r.speaker,
        verbatimQuote: r.verbatim_quote,
        docId: r.doc_id,
        pageNumber: Number(r.page_number),
        auditStatus: r.audit_status,
        auditDeltaPct: r.audit_delta_pct === null ? null : Number(r.audit_delta_pct),
        auditEvidenceQuote: r.audit_evidence_quote,
        auditEvidenceDocId: r.audit_evidence_doc_id,
        auditEvidencePageNumber: r.audit_evidence_page_number,
      };
      const list = byIsin.get(r.isin) ?? [];
      list.push(record);
      byIsin.set(r.isin, list);
    }

    const groups = holdings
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
      },
    );

    const audited = totals.promises - totals.pending;
    return NextResponse.json(
      {
        groups,
        totals: {
          ...totals,
          audited,
          deliveryRatePct: audited > 0 ? round2((totals.delivered / audited) * 100) : null,
        },
        labels: AUDIT_STATUS_LABEL,
        emptyState:
          rows.length === 0
            ? "No forward-looking management statements are stored for these holdings yet."
            : null,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message: "The promise ledger is unavailable. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: "PROMISE_LEDGER_FAILED", message: err instanceof Error ? err.message : "Failed." },
      { status: 500 },
    );
  }
}
