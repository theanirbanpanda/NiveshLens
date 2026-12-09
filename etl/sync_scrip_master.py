"""Dhan Scrip Master -> `instruments`.

The scrip master is the exchange-published identity map: ISIN, NSE symbol, BSE
scrip code, series, asset type and the ASM/GSM surveillance flag. It is the
single source of truth for resolving a broker holding (which may carry a
suffix such as `GOLDIETF-E`) to a canonical instrument.

Run:
    python etl/sync_scrip_master.py
    python etl/sync_scrip_master.py --file /path/to/scrip-master.csv
"""

from __future__ import annotations

import argparse
import csv
import io
import sys
from pathlib import Path

from common import connect, env, fetch, info, load_env, session, to_int, warn

DEFAULT_URL = "https://images.dhan.co/api-data/api-scrip-master-detailed.csv"
FALLBACK_URL = "https://images.dhan.co/api-data/api-scrip-master.csv"

# Columns differ between the compact and detailed exports. Discover by name
# instead of trusting a fixed index.
ISIN_COLUMNS = ("ISIN", "SEM_ISIN", "SM_ISIN")
SYMBOL_COLUMNS = ("UNDERLYING_SYMBOL", "SYMBOL_NAME", "SEM_TRADING_SYMBOL", "SEM_CUSTOM_SYMBOL", "SM_SYMBOL_NAME")
NAME_COLUMNS = ("DISPLAY_NAME", "SM_SYMBOL_NAME", "SYMBOL_NAME")
SERIES_COLUMNS = ("SERIES", "SEM_SERIES")
TYPE_COLUMNS = ("INSTRUMENT_TYPE", "INSTRUMENT", "SEM_INSTRUMENT_NAME")
SURVEILLANCE_COLUMNS = ("ASM_GSM_FLAG", "SEM_ASM_GSM", "ASM_GSM")
EXCHANGE_COLUMNS = ("EXCH_ID", "SEM_EXM_EXCH_ID", "SEM_EXCH_ID")
SEGMENT_COLUMNS = ("SEGMENT", "SEM_SEGMENT", "SEM_EXCH_SEGMENT")
BSE_CODE_COLUMNS = ("SECURITY_ID", "SEM_SMST_SECURITY_ID")


def pick(row: dict[str, str], columns: tuple[str, ...]) -> str:
    for column in columns:
        if column in row and row[column] not in (None, ""):
            return str(row[column]).strip()
    return ""


def asset_type(instrument: str, series: str, isin: str) -> str:
    text = f"{instrument} {series}".upper()
    if "ETF" in text:
        return "ETF"
    if isin.startswith("INE"):
        return "EQUITY"
    return "OTHER"


def load_rows(path: Path | None) -> list[dict[str, str]]:
    if path:
        text = path.read_text(encoding="utf-8-sig", errors="replace")
        info(f"reading local scrip master {path}")
    else:
        url = env("DHAN_SCRIP_MASTER_URL", DEFAULT_URL)
        sess = session()
        res = fetch(url, sess=sess, timeout=90)
        if res is None:
            warn(f"primary scrip master unavailable; trying {FALLBACK_URL}")
            res = fetch(env("DHAN_SCRIP_MASTER_FALLBACK_URL", FALLBACK_URL), sess=sess, timeout=90)
        if res is None:
            raise SystemExit("Dhan scrip master unavailable; refusing to seed from a guess")
        text = res.content.decode("utf-8-sig", errors="replace")
        info(f"downloaded {len(res.content) // 1024} KiB scrip master")

    reader = csv.DictReader(io.StringIO(text))
    return [dict(row) for row in reader]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--file", type=Path, help="use a local scrip-master CSV")
    args = parser.parse_args()

    load_env()
    rows = load_rows(args.file)
    if not rows:
        raise SystemExit("scrip master was empty")

    columns = set(rows[0].keys())
    if not any(c in columns for c in ISIN_COLUMNS):
        raise SystemExit(f"no ISIN column in scrip master; saw {sorted(columns)[:12]}")
    if not any(c in columns for c in SYMBOL_COLUMNS):
        raise SystemExit(f"no symbol column in scrip master; saw {sorted(columns)[:12]}")

    # Deduplicate on (exchange, ISIN, symbol). The detailed export repeats rows
    # per derivative expiry; only cash-market rows matter here.
    seen: dict[str, dict[str, object]] = {}
    skipped = 0
    for row in rows:
        exchange = pick(row, EXCHANGE_COLUMNS).upper()
        if exchange not in ("NSE", "BSE"):
            continue
        segment = pick(row, SEGMENT_COLUMNS).upper()
        if segment and segment not in ("E", "EQ", "C", "CM", "EQUITY"):
            continue
        isin = pick(row, ISIN_COLUMNS).upper()
        if len(isin) != 12:
            skipped += 1
            continue
        symbol = pick(row, SYMBOL_COLUMNS).upper()
        name = pick(row, NAME_COLUMNS) or symbol
        series = pick(row, SERIES_COLUMNS).upper() or None
        kind = asset_type(pick(row, TYPE_COLUMNS), series or "", isin)
        surveillance = pick(row, SURVEILLANCE_COLUMNS).strip()
        asm = surveillance not in ("", "0", "N", "NA", "NONE") and "NO" not in surveillance.upper()

        key = isin
        entry = seen.setdefault(
            key,
            {
                "isin": isin,
                "nse": None,
                "bse": None,
                "name": name,
                "series": series,
                "asset_type": kind,
                "asm": False,
                "asm_category": None,
            },
        )
        if exchange == "NSE":
            entry["nse"] = symbol
            entry["series"] = entry["series"] or series
        else:
            bse_code = pick(row, BSE_CODE_COLUMNS)
            if bse_code:
                entry["bse"] = bse_code
        if asm:
            entry["asm"] = True
            entry["asm_category"] = surveillance
        if kind == "ETF":
            entry["asset_type"] = "ETF"

    info(f"parsed {len(seen)} cash-market instruments ({skipped} rows without a valid ISIN)")

    sql = """
      insert into instruments
        (isin, nse_symbol, bse_scrip_code, company_name, asset_type, series,
         asm_gsm_flag, asm_gsm_category, updated_at)
      values (%s,%s,%s,%s,%s,%s,%s,%s, now())
      on conflict (isin) do update set
        nse_symbol = coalesce(excluded.nse_symbol, instruments.nse_symbol),
        bse_scrip_code = coalesce(excluded.bse_scrip_code, instruments.bse_scrip_code),
        company_name = coalesce(excluded.company_name, instruments.company_name),
        asset_type = excluded.asset_type,
        series = coalesce(excluded.series, instruments.series),
        asm_gsm_flag = excluded.asm_gsm_flag or instruments.asm_gsm_flag,
        asm_gsm_category = coalesce(excluded.asm_gsm_category, instruments.asm_gsm_category),
        updated_at = now()
    """

    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            """
            create table if not exists instruments (
              isin text primary key,
              nse_symbol text,
              bse_scrip_code text,
              company_name text,
              asset_type text not null default 'EQUITY',
              series text,
              asm_gsm_flag boolean not null default false,
              asm_gsm_category text,
              updated_at timestamptz not null default now()
            )
            """
        )
        count = 0
        params = []
        for entry in seen.values():
            params.append(
                (
                    entry["isin"],
                    entry["nse"],
                    entry["bse"],
                    entry["name"],
                    entry["asset_type"],
                    entry["series"],
                    entry["asm"],
                    entry["asm_category"],
                )
            )
            count += 1
        cur.executemany(sql, params)
        conn.commit()

    info(f"instruments: {count} upserted")
    return 0


if __name__ == "__main__":
    sys.exit(main())
