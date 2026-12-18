"""BSE Regulation 30/32 filings -> R2 (optional) -> tiered PDF text -> `filings`.

Tier 1  pypdf text extraction, accepted when a page has >= 150 non-whitespace
        characters.
Tier 2  LlamaParse OCR, used only when tier 1 fails and LLAMA_CLOUD_API_KEY is
        present.
Tier 3  stored as `unparsed` with the raw PDF in R2/local cache. Nothing is
        invented to fill the gap.

Run:
    python etl/sync_filings.py --days 3
"""

from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import os
import sys
import time
from pathlib import Path

from common import (
    IST,
    USER_AGENT,
    cache_path,
    connect,
    env,
    fetch,
    info,
    load_env,
    parse_ist_timestamp,
    filings_archive,
    session,
    sha256,
    warn,
)

BSE_API = (
    "https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w"
    "?strCat={cat}&strPrevDate={prev}&strScrip={scrip}&strSearch=P"
    "&strToDate={to}&strType=C&subcategory={sub}"
)
BSE_PDF = "https://www.bseindia.com/xml-data/corpfiling/AttachLive/{name}"
BSE_LIVE = "https://www.bseindia.com/xml-data/corpfiling/AttachLive/{name}"
RELEVANT = (
    "regulation 30",
    "regulation 32",
    "financial result",
    "earnings call",
    "investor presentation",
    "analyst",
    "transcript",
    "press release",
    "monitoring agency",
)


def bse_session():
    # api.bseindia.com sits behind Akamai bot manager, which rejects the TLS
    # fingerprint of plain `requests` (403 "Access Denied") while answering a
    # Chrome-impersonating client normally. Fall back to `requests` so the rest
    # of the ETL still runs if curl_cffi is unavailable.
    try:
        from curl_cffi import requests as curl_requests  # type: ignore

        s = curl_requests.Session(impersonate="chrome")
    except Exception:  # noqa: BLE001
        s = session()
    s.headers.update(
        {
            "Origin": "https://www.bseindia.com",
            "Referer": "https://www.bseindia.com/",
            "Accept": "application/json, text/plain, */*",
        }
    )
    try:
        s.get("https://www.bseindia.com/", timeout=25)
    except Exception as exc:  # noqa: BLE001
        warn(f"BSE session warm-up failed: {exc}")
    return s


def non_ws(text: str) -> int:
    return len("".join(text.split()))


def pg_text(value: str | None) -> str | None:
    """Postgres text columns reject NUL (0x00); PDF OCR can emit them."""
    return value.replace("\x00", "") if isinstance(value, str) else value


def extract_with_pypdf(pdf: bytes) -> tuple[str, list[str], int, int]:
    """Return (joined_text, page_texts, page_count, accepted_pages).

    Page text is kept separately so a downstream indexer can attach a truthful
    page number to every chunk instead of guessing.
    """
    from pypdf import PdfReader  # type: ignore

    reader = PdfReader(io.BytesIO(pdf))
    pages: list[str] = []
    accepted = 0
    for page in reader.pages:
        text = page.extract_text() or ""
        pages.append(text)
        if non_ws(text) >= 150:
            accepted += 1
    return "\n\n".join(pages), pages, len(reader.pages), accepted


def extract_with_llamaparse(
    pdf: bytes, filename: str
) -> tuple[str, list[str], int] | None:
    """Parse a scanned PDF with LlamaParse v2.

    v1 was retired (410 Gone). v2 returns per-page markdown, which keeps the
    page numbers truthful instead of collapsing the whole document to page 1.
    """
    key = env("LLAMA_CLOUD_API_KEY")
    if not key:
        warn("LlamaParse skipped: LLAMA_CLOUD_API_KEY absent")
        return None

    import requests

    headers = {"Authorization": f"Bearer {key}", "User-Agent": USER_AGENT}
    tier = env("LLAMA_PARSE_TIER", "cost_effective")
    try:
        res = requests.post(
            "https://api.cloud.llamaindex.ai/api/v2/parse/upload",
            headers=headers,
            files={"file": (filename, pdf, "application/pdf")},
            data={"configuration": json.dumps({"tier": tier, "version": "latest"})},
            timeout=180,
        )
        res.raise_for_status()
        job_id = res.json().get("id")
        if not job_id:
            warn("LlamaParse returned no job id")
            return None

        for _ in range(60):
            time.sleep(3)
            status = requests.get(
                f"https://api.cloud.llamaindex.ai/api/v2/parse/{job_id}",
                headers=headers,
                timeout=30,
            )
            status.raise_for_status()
            job = status.json().get("job") or {}
            state = job.get("status")
            if state in ("FAILED", "CANCELLED"):
                warn(f"LlamaParse job {job_id} ended {state}: {job.get('error_message')}")
                return None
            if state == "COMPLETED":
                result = requests.get(
                    f"https://api.cloud.llamaindex.ai/api/v2/parse/{job_id}?expand=markdown",
                    headers=headers,
                    timeout=60,
                )
                result.raise_for_status()
                pages = (result.json().get("markdown") or {}).get("pages") or []
                texts = [str(page.get("markdown") or "") for page in pages]
                full = "\n\n".join(texts).strip()
                if non_ws(full) <= 200:
                    warn(f"LlamaParse returned too little text for {filename}")
                    return None
                return full, texts, len(texts)
        warn(f"LlamaParse job {job_id} timed out")
        return None
    except Exception as exc:  # noqa: BLE001
        warn(f"LlamaParse failed for {filename}: {exc}")
        return None

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--days", type=int, default=3, help="lookback window in days")
    parser.add_argument("--limit", type=int, default=40)
    args = parser.parse_args()
    load_env()

    today = dt.datetime.now(IST).date()
    start = today - dt.timedelta(days=max(args.days, 1))
    sess = bse_session()

    # 18,000 scrips cannot be polled daily. Refresh the companies the app
    # actually answers about first (watchlist/indexed corpus), then spend any
    # remaining slots on a stable slice of the rest for discovery.
    scrips: list[str] = []
    # The BSE announcement API does not return an ISIN, so resolve it from the
    # scrip master instead of silently dropping every row.
    scrip_isin: dict[str, str] = {}
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            """
            select i.bse_scrip_code, i.isin
              from instruments i
             where i.bse_scrip_code is not null
             order by
               (exists (select 1 from indexed_stocks s
                         where upper(s.ticker) = upper(i.nse_symbol))) desc,
               (exists (select 1 from filing_chunks fc
                         where fc.isin = i.isin)) desc,
               i.bse_scrip_code
             limit %s
            """,
            (max(args.limit, 1),),
        )
        for code, isin in cur.fetchall():
            if code and isin:
                scrip_isin[str(code)] = str(isin).upper()
        scrips = list(scrip_isin)
    if not scrips:
        warn("no BSE scrip codes in instruments; run sync_scrip_master.py first")
        return 0

    api = env("BSE_ANNOUNCEMENT_API", BSE_API)
    archive_label, archive_put = filings_archive()
    filings: list[dict] = []

    for scrip in scrips[: args.limit]:
        url = api.format(
            cat=env("BSE_ANNOUNCEMENT_CATEGORY", "-1"),
            prev=start.strftime("%Y%m%d"),
            scrip=scrip,
            to=today.strftime("%Y%m%d"),
            sub=env("BSE_ANNOUNCEMENT_SUBCATEGORY", "-1"),
        )
        try:
            res = fetch(url, sess=sess, timeout=45, headers={"Accept": "application/json"})
        except Exception as exc:  # noqa: BLE001 - one slow scrip must not abort the run
            warn(f"BSE announcement fetch failed for scrip {scrip}: {exc}")
            continue
        if res is None:
            continue
        try:
            payload = res.json()
        except ValueError:
            continue
        rows = payload.get("Table") or payload.get("data") or []
        for row in rows:
            subject = str(row.get("NEWSSUB") or row.get("SUBCATNAME") or "")
            category = str(row.get("CATEGORYNAME") or "")
            haystack = f"{category} {subject}".lower()
            if not any(token in haystack for token in RELEVANT):
                continue
            attachment = str(
                row.get("ATTACHMENTNAME") or row.get("PDF_NAME") or row.get("PDFNAME") or ""
            ).strip()
            if not attachment.lower().endswith(".pdf"):
                continue
            isin = str(
                row.get("ISIN")
                or scrip_isin.get(str(row.get("SCRIP_CD") or scrip), "")
            ).upper()
            if len(isin) != 12:
                continue
            filings.append(
                {
                    "news_id": str(row.get("NEWSID") or row.get("NEWS_ID") or f"{scrip}-{attachment}"),
                    "isin": isin,
                    "scrip": scrip,
                    "category": category or None,
                    "subject": subject or None,
                    "filing_at": parse_ist_timestamp(
                        str(row.get("NEWS_DT") or row.get("DT_TM") or "")
                    ),
                    "attachment": attachment,
                }
            )

    info(f"candidate filings: {len(filings)}")
    if not filings:
        return 0

    upsert = """
      insert into filings
        (news_id, isin, bse_scrip_code, category, subject, filing_at, pdf_url,
         r2_key, sha256, page_count, char_count, parse_tier, parsed_text, pages, updated_at)
      values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb, now())
      on conflict (news_id) do update set
        category = excluded.category,
        subject = excluded.subject,
        filing_at = excluded.filing_at,
        pdf_url = excluded.pdf_url,
        r2_key = coalesce(excluded.r2_key, filings.r2_key),
        sha256 = excluded.sha256,
        page_count = excluded.page_count,
        char_count = excluded.char_count,
        parse_tier = excluded.parse_tier,
        parsed_text = coalesce(excluded.parsed_text, filings.parsed_text),
        pages = coalesce(excluded.pages, filings.pages),
        updated_at = now()
    """

    written = 0
    skipped = 0
    with connect() as conn:
        for item in filings:
            filename = item["attachment"]
            key = f"{item['isin']}/{filename}"
            local = cache_path(filename)
            pdf: bytes | None = None
            if local.exists():
                pdf = local.read_bytes()
            else:
                for base in (BSE_PDF, BSE_LIVE):
                    try:
                        res = fetch(base.format(name=filename), sess=sess, timeout=60)
                    except Exception as exc:  # noqa: BLE001
                        warn(f"PDF fetch failed for {filename} at {base}: {exc}")
                        continue
                    if res is not None and res.content.startswith(b"%PDF"):
                        pdf = res.content
                        local.write_bytes(pdf)
                        break
            if pdf is None:
                warn(f"PDF unavailable: {filename}")
                continue

            digest = sha256(pdf)
            r2_key = None
            if archive_put is not None:
                try:
                    if archive_put(key, pdf, "application/pdf"):
                        r2_key = key
                except Exception as exc:  # noqa: BLE001
                    # The text is the valuable part; a storage hiccup must not
                    # drop the filing. Reported, never hidden.
                    warn(f"archive upload failed for {filename}: {exc}")

            text = None
            pages = 0
            page_texts: list[str] | None = None
            tier = "unparsed"
            try:
                text, page_texts, pages, accepted = extract_with_pypdf(pdf)
                if pages > 0 and accepted >= max(1, int(pages * 0.6)):
                    tier = "pypdf"
                else:
                    page_texts = None
                    warn(f"tier 1 insufficient for {filename} ({accepted}/{pages} pages)")
                    ocr = extract_with_llamaparse(pdf, filename)
                    if ocr:
                        text, page_texts, pages = ocr
                        tier = "llamaparse"
                    else:
                        tier = "unparsed"
            except Exception as exc:  # noqa: BLE001
                warn(f"PDF parse failed for {filename}: {exc}")
                ocr = extract_with_llamaparse(pdf, filename)
                if ocr:
                    text, page_texts, pages = ocr
                    tier = "llamaparse"

            chars = non_ws(text or "")
            if page_texts:
                page_texts = [pg_text(p) or "" for p in page_texts]
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        upsert,
                        (
                            pg_text(item["news_id"]),
                            pg_text(item["isin"]),
                            pg_text(item["scrip"]),
                            pg_text(item["category"]),
                            pg_text(item["subject"]),
                            pg_text(item["filing_at"]),
                            BSE_PDF.format(name=filename),
                            r2_key,
                            digest,
                            pages,
                            chars,
                            tier,
                            pg_text(text[:2_000_000]) if text else None,
                            json.dumps(page_texts) if page_texts else None,
                        ),
                    )
                conn.commit()
            except Exception as exc:  # noqa: BLE001 - isolate one bad filing
                conn.rollback()
                skipped += 1
                warn(f"skip filing {filename}: {type(exc).__name__}: {exc}")
                continue
            written += 1
            info(f"{filename}: {tier} · {pages}p · {chars} chars")

    if skipped:
        warn(
            f"filings: {written} upserted, {skipped} skipped · archive={archive_label or 'local-cache'}"
        )
    else:
        info(f"filings: {written} upserted · archive={archive_label or 'local-cache'}")
    if written == 0 and skipped > 0:
        raise RuntimeError(f"no filing persisted; all {skipped} candidates failed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
