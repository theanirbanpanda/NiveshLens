import { NextResponse } from "next/server";
import { isDatabaseUnavailable, query } from "@/lib/db";
import { computeOverhang, reconcileUtilization, type LockinEventInput, type UtilizationRowInput } from "@/lib/reg32Lockin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  holdings?: Array<{ symbol?: string; isin?: string; currentValue?: number }>;
}

interface LockinRow {
  isin: string;
  listing_date: string | null;
  unlock_date: string;
  unlock_type: string;
  unlocking_shares: string | null;
  equity_pct: string | null;
  date_source: "exchange_notice" | "sebi_t3_estimate";
  source_note: string | null;
  source_url: string | null;
}

interface UtilizationRow {
  isin: string;
  fiscal_period: string;
  source_doc_id: string;
  object_name: string;
  original_allocation_cr: string | null;
  revised_allocation_cr: string | null;
  utilized_cumulative_cr: string | null;
  unutilized_cr: string | null;
  deviation_flag: boolean;
  monitoring_agency_remarks: string | null;
}

/**
 * POST /api/ipo-accountability — Reg-32 Annex A rows and lock-in overhang.
 * The arithmetic is recomputed here from stored shares/price/ADV; no model.
 */
export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Send JSON with a holdings array." }, { status: 400 });
  }
  const holdings = (Array.isArray(body.holdings) ? body.holdings : [])
    .map((h) => ({
      symbol: String(h.symbol ?? "").toUpperCase(),
      isin: String(h.isin ?? "").toUpperCase(),
      currentValue: Number(h.currentValue ?? 0),
    }))
    .filter((h) => h.isin);
  if (holdings.length === 0) {
    return NextResponse.json({ error: "No holdings with an ISIN were sent." }, { status: 400 });
  }
  const isins = [...new Set(holdings.map((h) => h.isin))];
  const portfolioValue = holdings.reduce((s, h) => s + (Number.isFinite(h.currentValue) ? h.currentValue : 0), 0);

  try {
    const lockinRows = await query<LockinRow>(
      `select isin, listing_date::text as listing_date, unlock_date::text as unlock_date,
              unlock_type, unlocking_shares::text as unlocking_shares, equity_pct::text as equity_pct,
              date_source, source_note, source_url
         from ipo_lockins
        where isin = any($1::text[])
        order by unlock_date`,
      [isins],
    );

    const utilizationRows = await query<UtilizationRow>(
      `select isin, fiscal_period, source_doc_id, object_name,
              original_allocation_cr::text, revised_allocation_cr::text,
              utilized_cumulative_cr::text, unutilized_cr::text,
              deviation_flag, monitoring_agency_remarks
         from ipo_proceeds_utilization
        where isin = any($1::text[])
        order by isin, fiscal_period desc, id`,
      [isins],
    );

    const priceRows = await query<{ isin: string; close: string }>(
      `select distinct on (isin) isin, close::text as close
         from eod_prices
        where isin = any($1::text[]) and close is not null
        order by isin, trade_date desc`,
      [isins],
    );
    const advRows = await query<{ isin: string; adv: string | null; sessions: string }>(
      `select isin, avg(volume)::text as adv, count(*)::text as sessions
         from (
           select isin, volume, trade_date,
                  row_number() over (partition by isin order by trade_date desc) as rn
             from eod_prices
            where isin = any($1::text[]) and volume is not null and volume > 0
         ) recent
        where rn <= 20
        group by isin`,
      [isins],
    );

    const priceByIsin = new Map<string, number | null>();
    for (const row of priceRows) priceByIsin.set(row.isin, Number(row.close));
    const advByIsin = new Map<string, number | null>();
    const sessionsByIsin = new Map<string, number>();
    for (const row of advRows) {
      advByIsin.set(row.isin, row.adv === null ? null : Number(row.adv));
      sessionsByIsin.set(row.isin, Number(row.sessions));
    }

    const events: LockinEventInput[] = lockinRows.map((r) => ({
      isin: r.isin,
      listingDate: r.listing_date,
      unlockDate: r.unlock_date,
      unlockType: r.unlock_type as LockinEventInput["unlockType"],
      unlockingShares: r.unlocking_shares === null ? null : Number(r.unlocking_shares),
      equityPct: r.equity_pct === null ? null : Number(r.equity_pct),
      dateSource: r.date_source,
      sourceNote: r.source_note,
      sourceUrl: r.source_url,
    }));

    const asOf = new Date().toISOString().slice(0, 10);
    const overhang = computeOverhang({
      events,
      asOf,
      priceByIsin,
      adv20dByIsin: advByIsin,
      portfolioValue,
      valueByIsin: new Map(holdings.map((h) => [h.isin, h.currentValue])),
    });

    // One Reg-32 annex table per (ISIN, period, monitoring report). The
    // ±0.5% reconciliation is computed here so the UI can show the proof, not
    // just a per-row "no deviation" badge.
    const annexGroups = new Map<string, UtilizationRowInput[]>();
    for (const r of utilizationRows) {
      const key = `${r.isin}|${r.fiscal_period}|${r.source_doc_id}`;
      const list = annexGroups.get(key) ?? [];
      list.push({
        objectName: r.object_name,
        originalAllocationCr: r.original_allocation_cr === null ? null : Number(r.original_allocation_cr),
        revisedAllocationCr: r.revised_allocation_cr === null ? null : Number(r.revised_allocation_cr),
        utilizedCumulativeCr: r.utilized_cumulative_cr === null ? null : Number(r.utilized_cumulative_cr),
        unutilizedCr: r.unutilized_cr === null ? null : Number(r.unutilized_cr),
        deviationFlag: r.deviation_flag,
        monitoringAgencyRemarks: r.monitoring_agency_remarks,
      });
      annexGroups.set(key, list);
    }
    const utilizationChecks = [...annexGroups.entries()].map(([key, rows]) => {
      const [isin, fiscalPeriod, sourceDocId] = key.split("|");
      return { isin, fiscalPeriod, sourceDocId, ...reconcileUtilization(rows) };
    });

    return NextResponse.json(
      {
        asOf,
        overhang,
        utilization: utilizationRows.map((r) => ({
          isin: r.isin,
          fiscalPeriod: r.fiscal_period,
          sourceDocId: r.source_doc_id,
          objectName: r.object_name,
          originalAllocationCr: r.original_allocation_cr === null ? null : Number(r.original_allocation_cr),
          revisedAllocationCr: r.revised_allocation_cr === null ? null : Number(r.revised_allocation_cr),
          utilizedCumulativeCr: r.utilized_cumulative_cr === null ? null : Number(r.utilized_cumulative_cr),
          unutilizedCr: r.unutilized_cr === null ? null : Number(r.unutilized_cr),
          deviationFlag: r.deviation_flag,
          monitoringAgencyRemarks: r.monitoring_agency_remarks,
        })),
        utilizationChecks,
        sessionsByIsin: Object.fromEntries(sessionsByIsin),
        emptyStates: {
          lockins: lockinRows.length === 0 ? "No exchange-notice lock-in schedule is stored for these holdings." : null,
          utilization:
            utilizationRows.length === 0
              ? "No Reg-32 monitoring-agency report is indexed for these holdings. Nothing is inferred."
              : null,
        },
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
          message: "IPO accountability data is unavailable. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: "IPO_ACCOUNTABILITY_FAILED", message: err instanceof Error ? err.message : "Failed." },
      { status: 500 },
    );
  }
}
