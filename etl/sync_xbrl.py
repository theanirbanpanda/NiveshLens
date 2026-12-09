"""NSE XBRL financial results -> `company_fundamentals`.

Exact reported numbers only. If a concept is absent from the filing it stays
NULL; nothing is derived by estimation. Deterministic ratios (OPM) are computed
from two reported values, never by a model.

Run:
    python etl/sync_xbrl.py
    python etl/sync_xbrl.py --limit 25
"""

from __future__ import annotations

import argparse
import datetime as dt
import sys
import xml.etree.ElementTree as ET

from common import (
    connect,
    env,
    fetch,
    info,
    load_env,
    parse_date,
    session,
    to_float,
    warn,
    warm_nse,
)

RESULTS_API = "https://www.nseindia.com/api/corporates-financial-results?index=equities&period=Quarterly"

# Concept aliases in priority order. Indian XBRL filers use different tags for
# the same line item; take the first reported value.
CONCEPTS = {
    "revenue": (
        "RevenueFromOperations",
        "RevenueFromOperationsNet",
        "IncomeFromOperations",
        "TotalRevenue",
        "Revenue",
    ),
    "ebitda": (
        "EarningsBeforeInterestTaxesDepreciationAndAmortisation",
        "EBITDA",
    ),
    "pat": ("ProfitLoss", "ProfitLossForPeriod", "NetProfitLoss"),
    "eps": ("EarningsPerShareBasic", "BasicEarningsLossPerShare", "EarningsPerShare"),
    "cfo": ("CashFlowsFromUsedInOperatingActivities", "NetCashFlowsFromOperatingActivities"),
    "debt_to_equity": ("DebtEquityRatio", "DebtToEquityRatio"),
    "promoter_pct": ("PromoterShareholdingPercentage", "ShareholdingOfPromoter"),
    "pledge_pct": ("PledgedSharesPercentage", "PledgeOfPromoterShares"),
}


def local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def fiscal_period(period_end: dt.date | None, relating_to: str) -> str:
    if period_end is None:
        return relating_to or "unknown"
    month = period_end.month
    quarter = {3: "Q4", 6: "Q1", 9: "Q2", 12: "Q3"}.get(month)
    if quarter is None:
        return relating_to or "unknown"
    fiscal_year = period_end.year + 1 if month >= 4 else period_end.year
    return f"{quarter} FY{str(fiscal_year)[-2:]}"


def parse_filing(xml_text: str) -> tuple[dict[str, float | None], str | None, dict]:
    """Return (values, period_end, raw) from an XBRL instance document."""
    root = ET.fromstring(xml_text)
    contexts: dict[str, dict[str, str]] = {}
    units: dict[str, str] = {}

    for node in root.iter():
        name = local(node.tag)
        if name == "context":
            ctx_id = node.attrib.get("id", "")
            info_map: dict[str, str] = {}
            for child in node.iter():
                child_name = local(child.tag)
                if child_name in ("startDate", "endDate", "instant"):
                    info_map[child_name] = (child.text or "").strip()
                if child_name == "explicitMember":
                    info_map.setdefault("dimensions", "")
                    info_map["dimensions"] += (child.text or "").strip()
            contexts[ctx_id] = info_map
        elif name == "unit":
            unit_id = node.attrib.get("id", "")
            measures = [local(m.tag) for m in node.iter() if local(m.tag) == "measure"]
            units[unit_id] = ",".join(measures)
        elif name == "contextRef" and node.attrib.get("id"):
            pass

    facts: list[dict] = []
    for node in root.iter():
        name = local(node.tag)
        concept = None
        for key, aliases in CONCEPTS.items():
            if name in aliases:
                concept = key
                break
        if concept is None:
            continue
        raw_value = (node.text or "").strip()
        if raw_value == "":
            continue
        value = to_float(raw_value)
        if value is None:
            continue
        ctx = contexts.get(node.attrib.get("contextRef", ""), {})
        period_end = parse_date(ctx.get("endDate") or ctx.get("instant"))
        facts.append(
            {
                "concept": concept,
                "value": value,
                "context": node.attrib.get("contextRef", ""),
                "period_end": period_end,
                "dimensions": ctx.get("dimensions", ""),
                "unit": units.get(node.attrib.get("unitRef", ""), ""),
                "decimals": node.attrib.get("decimals"),
                "tag": name,
            }
        )

    # Consolidated, undimensioned, latest-period facts win. A segment-dimension
    # fact is not company revenue and must not be summed into it.
    undimensioned = [f for f in facts if not f["dimensions"]]
    pool = undimensioned or facts
    period_end = max((f["period_end"] for f in pool if f["period_end"]), default=None)

    values: dict[str, float | None] = {key: None for key in CONCEPTS}
    chosen: dict[str, dict] = {}
    for fact in pool:
        if period_end and fact["period_end"] and fact["period_end"] != period_end:
            continue
        key = fact["concept"]
        if values[key] is None:
            values[key] = fact["value"]
            chosen[key] = fact
    raw = {"period_end": period_end, "facts": chosen}
    return values, period_end.isoformat() if period_end else None, raw


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=80, help="max filings to parse per run")
    parser.add_argument("--lookback-days", type=int, default=180)
    args = parser.parse_args()
    load_env()

    sess = session()
    warm_nse(sess)
    res = fetch(RESULTS_API, sess=sess, timeout=60, headers={"Accept": "application/json"})
    if res is None:
        warn("NSE financial-results API unavailable; fundamentals unchanged")
        return 0 if env("ETL_ALLOW_SKIP", "1") == "1" else 1

    try:
        payload = res.json()
    except ValueError:
        warn("NSE financial-results API returned non-JSON (session challenge); no change")
        return 0
    rows = payload if isinstance(payload, list) else payload.get("data", [])
    if not rows:
        warn("financial-results API returned zero rows")
        return 0

    cutoff = dt.date.today() - dt.timedelta(days=args.lookback_days)
    candidates = []
    for row in rows:
        isin = str(row.get("isin") or "").strip().upper()
        xbrl = row.get("xbrl") or row.get("xbrlUrl")
        filed = parse_date(row.get("filingDate") or row.get("filing_date"))
        if not isin or not xbrl:
            continue
        if filed and filed < cutoff:
            continue
        candidates.append((isin, xbrl, row))
    candidates = candidates[: args.limit]
    info(f"XBRL candidates: {len(candidates)}")

    upsert = """
      insert into company_fundamentals
        (isin, fiscal_period, period_end, revenue, ebitda, opm_pct, pat, eps,
         cfo, debt_to_equity, promoter_pct, pledge_pct, source, source_url, raw, updated_at)
      values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb, now())
      on conflict (isin, fiscal_period) do update set
        period_end = coalesce(excluded.period_end, company_fundamentals.period_end),
        revenue = coalesce(excluded.revenue, company_fundamentals.revenue),
        ebitda = coalesce(excluded.ebitda, company_fundamentals.ebitda),
        opm_pct = coalesce(excluded.opm_pct, company_fundamentals.opm_pct),
        pat = coalesce(excluded.pat, company_fundamentals.pat),
        eps = coalesce(excluded.eps, company_fundamentals.eps),
        cfo = coalesce(excluded.cfo, company_fundamentals.cfo),
        debt_to_equity = coalesce(excluded.debt_to_equity, company_fundamentals.debt_to_equity),
        promoter_pct = coalesce(excluded.promoter_pct, company_fundamentals.promoter_pct),
        pledge_pct = coalesce(excluded.pledge_pct, company_fundamentals.pledge_pct),
        raw = excluded.raw,
        updated_at = now()
    """

    written = 0
    import json as jsonlib

    with connect() as conn, conn.cursor() as cur:
        for isin, url, row in candidates:
            try:
                res = fetch(url, sess=sess, timeout=45)
                if res is None:
                    continue
                values, period_end, raw = parse_filing(res.text)
            except Exception as exc:  # noqa: BLE001 - one bad filing must not stop the run
                warn(f"XBRL parse failed for {isin}: {exc}")
                continue

            period = fiscal_period(parse_date(period_end), str(row.get("relatingTo") or ""))
            revenue = values.get("revenue")
            ebitda = values.get("ebitda")
            opm = None
            if revenue and ebitda is not None and revenue != 0:
                opm = round(ebitda / revenue * 100, 4)
            cur.execute(
                upsert,
                (
                    isin,
                    period,
                    period_end,
                    revenue,
                    ebitda,
                    opm,
                    values.get("pat"),
                    values.get("eps"),
                    values.get("cfo"),
                    values.get("debt_to_equity"),
                    values.get("promoter_pct"),
                    values.get("pledge_pct"),
                    "NSE-XBRL",
                    url,
                    jsonlib.dumps(raw, default=str),
                ),
            )
            written += 1
        conn.commit()

    info(f"company_fundamentals: {written} filings upserted")
    return 0


if __name__ == "__main__":
    sys.exit(main())
