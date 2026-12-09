"""Shared helpers for the NiveshLens exchange-native ETL spine.

Design rules:

* Real exchange data only. Every parser fails loudly on an unexpected shape
  instead of substituting sample values.
* Optional infrastructure degrades with an explicit warning. R2, Dhan and
  LlamaParse may be absent; nothing else is required.
* Every script is safe to re-run. Upserts are keyed on the exchange identity
  (ISIN, trade date, fiscal period, filing hash).
"""

from __future__ import annotations

import datetime as dt
import hashlib
import io
import json
import os
import sys
import time
import warnings
import zipfile
from pathlib import Path
from typing import Any, Iterable, Iterator

import requests

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CACHE_DIR = ROOT / ".cache" / "etl"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30), name="IST")
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)


# ─────────────────────────────────────────────────────────────────────────────
# Environment
# ─────────────────────────────────────────────────────────────────────────────
def load_env() -> None:
    """Load .env.local then .env without overwriting real process env."""
    for name in (".env.local", ".env"):
        path = ROOT / name
        if not path.exists():
            continue
        for raw in path.read_text().splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value


def env(key: str, default: str | None = None) -> str | None:
    value = os.environ.get(key)
    return value if value not in (None, "") else default


def warn(message: str) -> None:
    print(f"[warn] {message}", file=sys.stderr)


def info(message: str) -> None:
    print(f"[etl] {message}", flush=True)


def today_ist() -> dt.date:
    return dt.datetime.now(IST).date()


def parse_date(value: str | None) -> dt.date | None:
    if not value:
        return None
    value = value.strip()
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%d-%b-%Y", "%Y%m%d", "%d %b %Y"):
        try:
            return dt.datetime.strptime(value, fmt).date()
        except ValueError:
            continue
    return None


def to_float(value: Any) -> float | None:
    if value is None:
        return None
    text = str(value).strip().replace(",", "").replace("₹", "").replace("%", "")
    if text in ("", "-", "--", "NA", "N/A", "None", "null"):
        return None
    try:
        return float(text)
    except ValueError:
        return None


def to_int(value: Any) -> int | None:
    number = to_float(value)
    return int(number) if number is not None else None


# ─────────────────────────────────────────────────────────────────────────────
# HTTP
# ─────────────────────────────────────────────────────────────────────────────
def session() -> requests.Session:
    s = requests.Session()
    s.headers.update(
        {
            "User-Agent": USER_AGENT,
            "Accept": "text/csv,application/json,application/xml,text/xml,*/*",
            "Accept-Language": "en-IN,en;q=0.9",
            "Referer": "https://www.nseindia.com/",
        }
    )
    return s


def fetch(
    url: str,
    *,
    sess: requests.Session | None = None,
    params: dict[str, Any] | None = None,
    timeout: int = 45,
    attempts: int = 3,
    headers: dict[str, str] | None = None,
) -> requests.Response | None:
    """GET with backoff. Returns None on a terminal 404/403 (no data), raises otherwise."""
    s = sess or session()
    last: Exception | None = None
    for attempt in range(attempts):
        try:
            res = s.get(url, params=params, timeout=timeout, headers=headers)
            if res.status_code in (404, 410):
                warn(f"no data at {url} ({res.status_code})")
                return None
            if res.status_code in (401, 403):
                warn(f"access denied at {url} ({res.status_code}); session warm-up may be required")
                return None
            if res.status_code == 429:
                wait = min(2 ** attempt * 5, 40)
                warn(f"rate limited by {url}; sleeping {wait}s")
                time.sleep(wait)
                continue
            res.raise_for_status()
            return res
        except Exception as exc:  # noqa: BLE001 - retried below
            last = exc
            time.sleep(min(2 ** attempt * 2, 15))
    if last:
        raise last
    return None


def warm_nse(sess: requests.Session) -> None:
    """NSE sets cookies on the HTML page; archives reject requests without them."""
    try:
        sess.get("https://www.nseindia.com/", timeout=20)
        sess.get("https://www.nseindia.com/market-data/live-equity-market", timeout=20)
    except Exception as exc:  # noqa: BLE001
        warn(f"NSE session warm-up failed: {exc}")


def unzip_first_csv(payload: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(payload)) as zf:
        for name in zf.namelist():
            if name.lower().endswith((".csv", ".txt")):
                return zf.read(name).decode("utf-8-sig", errors="replace")
    raise ValueError("zip contained no CSV")


# ─────────────────────────────────────────────────────────────────────────────
# Database
# ─────────────────────────────────────────────────────────────────────────────
def database_url() -> str:
    url = env("DATABASE_URL")
    if not url:
        raise SystemExit("DATABASE_URL is required for the ETL database step")
    if "sslmode=" not in url and "localhost" not in url and "127.0.0.1" not in url:
        url += ("&" if "?" in url else "?") + "sslmode=require"
    return url


def connect():
    try:
        import psycopg  # type: ignore
    except ImportError as exc:  # pragma: no cover
        raise SystemExit("psycopg is required: pip install -r etl/requirements.txt") from exc
    return psycopg.connect(database_url(), autocommit=False)


def chunked(rows: list[Any], size: int = 500) -> Iterator[list[Any]]:
    for i in range(0, len(rows), size):
        yield rows[i : i + size]


def upsert_many(
    cur,
    sql: str,
    rows: Iterable[Iterable[Any]],
    *,
    batch: int = 500,
) -> int:
    total = 0
    batch_rows: list[Iterable[Any]] = []
    for row in rows:
        batch_rows.append(row)
        if len(batch_rows) >= batch:
            cur.executemany(sql, batch_rows)
            total += len(batch_rows)
            batch_rows = []
    if batch_rows:
        cur.executemany(sql, batch_rows)
        total += len(batch_rows)
    return total


# ─────────────────────────────────────────────────────────────────────────────
# Optional R2 / S3 storage
# ─────────────────────────────────────────────────────────────────────────────
def r2_client():
    """Return a boto3 S3 client for Cloudflare R2, or None with a warning."""
    required = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]
    missing = [k for k in required if not env(k)]
    if missing:
        warn(f"R2 disabled: missing {', '.join(missing)}; filings stay local")
        return None
    try:
        import boto3  # type: ignore
        from botocore.config import Config  # type: ignore
    except ImportError:
        warn("R2 disabled: boto3 not installed (pip install -r etl/requirements.txt)")
        return None

    endpoint = env("R2_ENDPOINT") or f"https://{env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com"
    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=env("R2_ACCESS_KEY_ID"),
        aws_secret_access_key=env("R2_SECRET_ACCESS_KEY"),
        region_name=env("R2_REGION", "auto"),
        config=Config(signature_version="s3v4"),
    )


def r2_upload(client, key: str, body: bytes, content_type: str) -> bool:
    if client is None:
        return False
    client.put_object(
        Bucket=env("R2_BUCKET"),
        Key=key,
        Body=body,
        ContentType=content_type,
    )
    return True


# ─────────────────────────────────────────────────────────────────────────────
# Misc
# ─────────────────────────────────────────────────────────────────────────────
def sha256(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


def cache_path(name: str) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return CACHE_DIR / name


def write_json(name: str, payload: Any) -> Path:
    path = DATA_DIR / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, default=str) + "\n")
    return path


def parse_ist_timestamp(value: str | None) -> str | None:
    """BSE returns '2026-12-09T18:12:33.123' without a zone; treat it as IST."""
    if not value:
        return None
    cleaned = value.strip().replace("Z", "+00:00")
    try:
        parsed = dt.datetime.fromisoformat(cleaned)
    except ValueError:
        date = parse_date(value)
        return date.isoformat() if date else None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=IST)
    return parsed.isoformat()


# Silence the noisy urllib3 warning emitted by corporate proxies; real errors
# still surface as exceptions.
warnings.filterwarnings("ignore", message="Unverified HTTPS request")
