"""NSE/BSE bhavcopy, delivery and index closes -> `eod_prices`, `index_closes`.

Holiday guard: if the exchange published nothing for the requested date the
script exits 0 with an explicit "no trading data" line. That is a market
holiday, not a failure, and it must never overwrite yesterday's prices.

Run:
    python etl/sync_bhavcopy.py                 # today (IST)
    python etl/sync_bhavcopy.py --date 2026-12-08
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import sys

from common import (
    connect,
    env,
    fetch,
    info,
    load_env,
    parse_date,
    session,
    to_float,
    to_int,
    unzip_first_csv,
    warn,
)

NSE_UDIFF = "https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_{ymd}_F_0000.csv.zip"
NSE_DELIVERY = "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{dmy}.csv"
NSE_INDICES = "https://nsearchives.nseindia.com/content/indices/ind_close_all_{dmy}.csv"
BSE_UDIFF = "https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_{ymd}_F_0000.CSV"


def column(row: dict[str, str], *names: str) -> str:
    lowered = {k.strip().lower(): v for k, v in row.items() if k}
    for name in names:
        value = lowered.get(name.lower())
        if value not in (None, ""):
            return str(value).strip()
    return ""


def read_csv(text: str) -> list[dict[str, str]]:
    return [dict(row) for row in csv.DictReader(io.StringIO(text))]


def parse_nse_bhavcopy(text: str, trade_date: dt.date) -> list[tuple]:
    rows = []
    for raw in read_csv(text):
        isin = column(raw, "ISIN").upper()
        series = column(raw, "SctySrs", "SERIES").upper()
        if not isin:
            continue
        instrument = column(raw, "FinInstrmTp", "INSTRUMENT").upper()
        if instrument and instrument not in ("STK", "EQ"):
            continue
        close = to_float(column(raw, "ClsPric", "CLOSE"))
        if close is None:
            continue
        volume = to_int(column(raw, "TtlTradgVol", "TOTTRDQTY"))
        turnover = to_float(column(raw, "TtlTrfVal", "TOTTRDVAL"))
        rows.append(
            (
                isin,
                trade_date,
                series or None,
                to_float(column(raw, "OpnPric", "OPEN")),
                to_float(column(raw, "HghPric", "HIGH")),
                to_float(column(raw, "LwPric", "LOW")),
                close,
                to_float(column(raw, "PrvsClsgPric", "PREVCLOSE")),
                volume,
                turnover,
                None,
                None,
                "NSE",
            )
        )
    return rows


def parse_bse_bhavcopy(text: str, trade_date: dt.date) -> list[tuple]:
    rows = []
    for raw in read_csv(text):
        isin = column(raw, "ISIN", "ISIN Code").upper()
        if len(isin) != 12:
            continue
        series = column(raw, "SctySrs", "SERIES", "GROUP").upper()
        close = to_float(column(raw, "ClsPric", "CLOSE", "Close Price"))
        if close is None:
            continue
        rows.append(
            (
                isin,
                trade_date,
                series or None,
                to_float(column(raw, "OpnPric", "OPEN")),
                to_float(column(raw, "HghPric", "HIGH")),
                to_float(column(raw, "LwPric", "LOW")),
                close,
                to_float(column(raw, "PrvsClsgPric", "PREVCLOSE")),
                to_int(column(raw, "TtlTradgVol", "NO_OF_SHRS", "Volume")),
                to_float(column(raw, "TtlTrfVal", "NET_TURNOV", "Turnover")),
                None,
                None,
                "BSE",
            )
        )
    return rows


def parse_delivery(text: str) -> dict[str, tuple[int | None, float | None]]:
    """SYMBOL/SERIES -> (delivery qty, delivery %)."""
    out: dict[str, tuple[int | None, float | None]] = {}
    for raw in read_csv(text):
        symbol = column(raw, "SYMBOL").upper()
        series = column(raw, "SERIES").upper()
        if not symbol:
            continue
        qty = to_int(column(raw, "DELIV_QTY"))
        pct = to_float(column(raw, "DELIV_PER"))
        out[f"{symbol}|{series}"] = (qty, pct)
    return out


def parse_indices(text: str, trade_date: dt.date) -> list[tuple]:
    rows = []
    for raw in read_csv(text):
        name = column(raw, "Index Name", "INDEX_NAME")
        close = to_float(column(raw, "Closing Index Value", "CLOSE"))
        if not name or close is None:
            continue
        rows.append(
            (
                name,
                trade_date,
                to_float(column(raw, "Open Index Value", "OPEN")),
                to_float(column(raw, "High Index Value", "HIGH")),
                to_float(column(raw, "Low Index Value", "LOW")),
                close,
                to_float(column(raw, "Points Change", "POINTS_CHANGE")),
                to_float(column(raw, "Change(%)", "PERCENT_CHANGE")),
                to_float(column(raw, "P/E", "PE")),
                to_float(column(raw, "P/B", "PB")),
                to_float(column(raw, "Div Yield", "DIV_YIELD")),
            )
        )
    return rows


UPSERT_PRICE = """
  insert into eod_prices
    (isin, trade_date, series, open, high, low, close, prev_close, volume,
     turnover, delivery_qty, delivery_pct, source)
  values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
  on conflict (isin, trade_date) do update set
    series = coalesce(excluded.series, eod_prices.series),
    open = coalesce(excluded.open, eod_prices.open),
    high = coalesce(excluded.high, eod_prices.high),
    low = coalesce(excluded.low, eod_prices.low),
    close = excluded.close,
    prev_close = coalesce(excluded.prev_close, eod_prices.prev_close),
    volume = coalesce(excluded.volume, eod_prices.volume),
    turnover = coalesce(excluded.turnover, eod_prices.turnover),
    delivery_qty = coalesce(excluded.delivery_qty, eod_prices.delivery_qty),
    delivery_pct = coalesce(excluded.delivery_pct, eod_prices.delivery_pct),
    source = excluded.source
"""

UPSERT_INDEX = """
  insert into index_closes
    (index_name, trade_date, open, high, low, close, points_change,
     change_pct, pe, pb, div_yield)
  values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
  on conflict (index_name, trade_date) do update set
    open = excluded.open, high = excluded.high, low = excluded.low,
    close = excluded.close, points_change = excluded.points_change,
    change_pct = excluded.change_pct, pe = excluded.pe, pb = excluded.pb,
    div_yield = excluded.div_yield
"""


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--date", help="trade date (YYYY-MM-DD); defaults to today IST")
    args = parser.parse_args()
    load_env()

    trade_date = parse_date(args.date) if args.date else None
    if trade_date is None:
        trade_date = dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).date()

    if trade_date.weekday() >= 5:
        info(f"{trade_date} is a weekend; no bhavcopy expected (holiday guard)")
        return 0

    ymd = trade_date.strftime("%Y%m%d")
    dmy = trade_date.strftime("%d%m%Y")
    sess = session()
    sess.headers["Referer"] = "https://www.nseindia.com/all-reports"

    prices: list[tuple] = []
    source = "NSE"

    nse = fetch(NSE_UDIFF.format(ymd=ymd), sess=sess)
    if nse is not None:
        prices = parse_nse_bhavcopy(unzip_first_csv(nse.content), trade_date)
        info(f"NSE bhavcopy: {len(prices)} cash-market rows for {trade_date}")
    if not prices:
        warn("NSE bhavcopy unavailable; trying BSE UDiFF")
        bse = fetch(BSE_UDIFF.format(ymd=ymd), sess=sess)
        if bse is not None:
            prices = parse_bse_bhavcopy(bse.content.decode("utf-8-sig", errors="replace"), trade_date)
            source = "BSE"
            info(f"BSE bhavcopy: {len(prices)} rows for {trade_date}")

    if not prices:
        warn(f"no trading data published for {trade_date}; treating as a market holiday")
        return 0

    # Delivery data is NSE-only and keyed by symbol, not ISIN. Resolve through
    # instruments rather than assuming the symbols line up.
    delivery = fetch(NSE_DELIVERY.format(dmy=dmy), sess=sess)
    delivery_map: dict[str, tuple[int | None, float | None]] = {}
    if delivery is not None:
        delivery_map = parse_delivery(delivery.content.decode("utf-8-sig", errors="replace"))
        info(f"delivery rows: {len(delivery_map)}")

    with connect() as conn, conn.cursor() as cur:
        if delivery_map:
            cur.execute("select isin, nse_symbol, series from instruments where nse_symbol is not null")
            by_isin: dict[str, list[tuple[str, str]]] = {}
            for isin, sym, series in cur.fetchall():
                by_isin.setdefault(str(isin), []).append(
                    (str(sym).upper(), str(series or "").upper())
                )
            enriched: list[tuple] = []
            for row in prices:
                isin = row[0]
                hit = None
                for sym, series in by_isin.get(isin, []):
                    for key in (f"{sym}|{row[2] or ''}", f"{sym}|{series}", f"{sym}|EQ"):
                        if key in delivery_map:
                            hit = delivery_map[key]
                            break
                    if hit:
                        break
                if hit:
                    row = row[:10] + (hit[0], hit[1], row[12])
                enriched.append(row)
            prices = enriched

        cur.executemany(UPSERT_PRICE, prices)
        # 20-day average daily turnover, computed from the stored rows only.
        cur.execute(
            """
            with windowed as (
              select ctid,
                     avg(turnover) over (
                       partition by isin order by trade_date desc
                       rows between current row and 19 following
                     ) as adv
              from eod_prices
             where turnover is not null
            )
            update eod_prices p
               set adv_20d = round(w.adv::numeric, 2)
              from windowed w
             where p.ctid = w.ctid
               and p.trade_date >= current_date - 45
            """
        )

        indices = fetch(NSE_INDICES.format(dmy=dmy), sess=sess)
        index_rows = 0
        if indices is not None:
            index_rows_list = parse_indices(indices.content.decode("utf-8-sig", errors="replace"), trade_date)
            if index_rows_list:
                cur.executemany(UPSERT_INDEX, index_rows_list)
            index_rows = len(index_rows_list)
            info(f"index closes: {index_rows}")
        else:
            warn("NSE index closes unavailable for this date")

        # ── Retention ────────────────────────────────────────────────────────
        # The app only ever reads the latest close and the last 20 sessions of
        # volume (lib/demoPortfolio.ts, app/api/ipo-accountability/route.ts,
        # scripts/seed-lockins.ts). Keeping every row forever grows this table
        # by ~2.7 MB/day, which fills the free 500 MB database in ~7 months.
        # 90 days is 4.5x the longest lookback actually used. Set
        # PRICE_RETENTION_DAYS=0 to keep history forever.
        retention_days = to_int(env("PRICE_RETENTION_DAYS", "90")) or 0
        pruned = 0
        if retention_days > 0:
            cur.execute(
                """
                delete from eod_prices
                 where trade_date < (
                   select max(trade_date) from eod_prices
                 ) - %s::int
                """,
                (retention_days,),
            )
            pruned = cur.rowcount

        conn.commit()

    retention_note = (
        f" · pruned {pruned} rows older than {retention_days}d"
        if retention_days > 0
        else " · retention off"
    )
    info(
        f"eod_prices: {len(prices)} upserted from {source} for {trade_date}"
        f"{retention_note}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
