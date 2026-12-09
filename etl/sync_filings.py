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
    r2_client,
    r2_upload,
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
    s = session()
    s.headers.update(
        {
            "Origin": "https://www.bseindia.com",
            "Referer": "https://www.bseindia.com/corporates/ann.html",
            "Accept": "application/json, text/plain, */*",
        }
    )
    try:
        s.get("https://www.bseindia.com/corporates/ann.html", timeout=25)
    except Exception as exc:  # noqa: BLE001
        warn(f"BSE session warm-up failed: {exc}")
    return s


def non_ws(text: str) -> int:
    return len("".join(text.split()))


def extract_with_pypdf(pdf: bytes) -> tuple[str, int, int]:
    """Return (text, pages, accepted_pages). Raises if pypdf is unavailable."""
    from pypdf import PdfReader  # type: ignore

    reader = PdfReader(io.BytesIO(pdf))
    pages: list[str] = []
    accepted = 0
    for page in reader.pages:
        text = page.extract_text() or ""
        pages.append(text)
        if non_ws(text) >= 150:
            accepted += 1
    return "\n\n".join(pages), len(reader.pages), accepted


def extract_with_llamaparse(pdf: bytes, filename: str) -> str | None:
    key = env("LLAMA_CLOUD_API_KEY")
    if not key:
        warn("LlamaParse skipped: LLAMA_CLOUD_API_KEY absent")
        return None

    import requests

    headers = {"Authorization": f"Bearer {key}", "User-Agent": USER_AGENT}
    try:
        res = requests.post(
            "https://api.cloud.llamaindex.ai/api/parsing/upload",
            headers=headers,
            files={"file": (filename, pdf, "application/pdf")},
            data={"result_type": "markdown", "language": "en"},
            timeout=90,
        )
        res.raise_for_status()
        job_id = res.json().get("id")
        if not job_id:
            warn("LlamaParse returned no job id")
            return None

        for _ in range(30):
            time.sleep(4)
            status = requests.get(
                f"https://api.cloud.llamaindex.ai/api/parsing/job/{job_id}",
                headers=headers,
                timeout=30,
            )
            status.raise_for_status()
            state = status.json().get("status")
            if state == "SUCCESS":
                result = requests.get(
                    f"https://api.cloud.llamaindex.ai/api/parsing/job/{job_id}/result/markdown",
                    headers=headers,
                    timeout=60,
                )
                result.raise_for_status()
                body = result.json()
                return body.get("markdown") or body.get("text")
            if state in ("ERROR", "CANCELLED"):
                warn(f"LlamaParse job {job_id} ended {state}")
                return None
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

    scrips: list[str] = []
    with connect() as conn, conn.cursor() as cur:
        cur.execute("select bse_scrip_code from instruments where bse_scrip_code is not null")
        scrips = [str(row[0]) for row in cur.fetchall() if row[0]]
    if not scrips:
        warn("no BSE scrip codes in instruments; run sync_scrip_master.py first")
        return 0

    api = env("BSE_ANNOUNCEMENT_API", BSE_API)
    r2 = r2_client()
    filings: list[dict] = []

    for scrip in scrips[: args.limit]:
        url = api.format(
            cat=env("BSE_ANNOUNCEMENT_CATEGORY", "-1"),
            prev=start.strftime("%Y%m%d"),
            scrip=scrip,
            to=today.strftime("%Y%m%d"),
            sub=env("BSE_ANNOUNCEMENT_SUBCATEGORY", "-1"),
        )
        res = fetch(url, sess=sess, timeout=45, headers={"Accept": "application/json"})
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
            isin = str(row.get("ISIN") or "").upper()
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
         r2_key, sha256, page_count, char_count, parse_tier, parsed_text, updated_at)
      values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s, now())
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
        updated_at = now()
    """

    written = 0
    with connect() as conn, conn.cursor() as cur:
        for item in filings:
            filename = item["attachment"]
            key = f"filings/{item['isin']}/{filename}"
            local = cache_path(filename)
            pdf: bytes | None = None
            if local.exists():
                pdf = local.read_bytes()
            else:
                for base in (BSE_PDF, BSE_LIVE):
                    res = fetch(base.format(name=filename), sess=sess, timeout=60)
                    if res is not None and res.content.startswith(b"%PDF"):
                        pdf = res.content
                        local.write_bytes(pdf)
                        break
            if pdf is None:
                warn(f"PDF unavailable: {filename}")
                continue

            digest = sha256(pdf)
            r2_key = None
            if r2_upload(r2, key, pdf, "application/pdf"):
                r2_key = key

            text = None
            pages = 0
            tier = "unparsed"
            try:
                text, pages, accepted = extract_with_pypdf(pdf)
                if pages > 0 and accepted >= max(1, int(pages * 0.6)):
                    tier = "pypdf"
                else:
                    warn(f"tier 1 insufficient for {filename} ({accepted}/{pages} pages)")
                    ocr = extract_with_llamaparse(pdf, filename)
                    if ocr and non_ws(ocr) > 200:
                        text = ocr
                        tier = "llamaparse"
                    else:
                        tier = "unparsed"
            except Exception as exc:  # noqa: BLE001
                warn(f"PDF parse failed for {filename}: {exc}")
                ocr = extract_with_llamaparse(pdf, filename)
                if ocr and non_ws(ocr) > 200:
                    text = ocr
                    tier = "llamaparse"

            chars = non_ws(text or "")
            cur.execute(
                upsert,
                (
                    item["news_id"],
                    item["isin"],
                    item["scrip"],
                    item["category"],
                    item["subject"],
                    item["filing_at"],
                    BSE_PDF.format(name=filename),
                    r2_key,
                    digest,
                    pages,
                    chars,
                    tier,
                    text[:2_000_000] if text else None,
                ),
            )
            written += 1
            info(f"{filename}: {tier} · {pages}p · {chars} chars")
        conn.commit()

    info(f"filings: {written} upserted")
    return 0


if __name__ == "__main__":
    sys.exit(main())
