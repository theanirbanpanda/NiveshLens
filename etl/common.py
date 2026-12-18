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
from urllib.parse import urlsplit, urlunsplit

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
    # Supabase's session-mode pooler (port 5432) caps every client at 15
    # connections; Vercel's parallel serverless reads and scheduled GitHub
    # runs exhausting that budget is what produces EMAXCONNSESSION. Route the
    # ETL through transaction mode (port 6543) on the same pooler, mirroring
    # lib/db.ts. DB_POOLER_PORT is an explicit escape hatch for other hosts.
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        port = parts.port
        override = env("DB_POOLER_PORT")
        target_port: int | None = None
        if override and override.isdigit():
            target_port = int(override)
        elif host.endswith(".pooler.supabase.com") and port in (None, 5432):
            target_port = 6543
        if target_port is not None and target_port != port:
            hostport = parts.netloc.rsplit("@", 1)[-1]
            if port is None:
                new_hostport = f"{hostport}:{target_port}"
            else:
                new_hostport = f"{hostport.rsplit(':', 1)[0]}:{target_port}"
            netloc = parts.netloc[: len(parts.netloc) - len(hostport)] + new_hostport
            url = urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment))
    except ValueError:
        pass
    if "sslmode=" not in url and "localhost" not in url and "127.0.0.1" not in url:
        url += ("&" if "?" in url else "?") + "sslmode=require"
    return url


def connect():
    try:
        import psycopg  # type: ignore
    except ImportError as exc:  # pragma: no cover
        raise SystemExit("psycopg is required: pip install -r etl/requirements.txt") from exc
    # Transaction-mode pooling (PgBouncer/Supavisor) hands each transaction to
    # whichever backend is free, so server-side prepared statements cannot be
    # carried across queries. Disable psycopg's automatic preparation; unnamed
    # statements still work normally and local/session-mode connections keep
    # producing identical results.
    return psycopg.connect(database_url(), autocommit=False, prepare_threshold=None)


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
# Filing PDF archive: Supabase Storage (no card) first, R2 second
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


def _supabase_headers() -> dict[str, str]:
    key = env("SUPABASE_SERVICE_KEY")
    return {"Authorization": f"Bearer {key}", "apikey": key}


def _ensure_supabase_bucket(bucket: str) -> None:
    """Create the private bucket on first use; ignore 'already exists'."""
    base = env("SUPABASE_URL").rstrip("/")
    headers = _supabase_headers()
    res = requests.get(f"{base}/storage/v1/bucket", headers=headers, timeout=30)
    if res.status_code == 200:
        names = {str(b.get("name") or b.get("id") or "") for b in res.json()}
        if bucket in names:
            return
    created = requests.post(
        f"{base}/storage/v1/bucket",
        headers={**headers, "Content-Type": "application/json"},
        json={"id": bucket, "name": bucket, "public": False},
        timeout=30,
    )
    if created.status_code not in (200, 201) and "already exists" not in created.text.lower():
        raise RuntimeError(
            f"bucket create failed: {created.status_code} {created.text[:120]}"
        )


def _supabase_upload(bucket: str, key: str, body: bytes, content_type: str) -> None:
    base = env("SUPABASE_URL").rstrip("/")
    res = requests.post(
        f"{base}/storage/v1/object/{bucket}/{key}",
        headers={
            **_supabase_headers(),
            "Content-Type": content_type,
            "x-upsert": "true",
        },
        data=body,
        timeout=120,
    )
    if res.status_code not in (200, 201):
        raise RuntimeError(f"upload failed: {res.status_code} {res.text[:160]}")


def _supabase_used_bytes(bucket: str, prefix: str = "", depth: int = 0) -> int:
    """Total object bytes in a bucket, walking folder prefixes."""
    base = env("SUPABASE_URL").rstrip("/")
    total = 0
    offset = 0
    while True:
        res = requests.post(
            f"{base}/storage/v1/object/list/{bucket}",
            headers={**_supabase_headers(), "Content-Type": "application/json"},
            json={"prefix": prefix, "limit": 1000, "offset": offset},
            timeout=60,
        )
        res.raise_for_status()
        rows = res.json()
        for entry in rows:
            name = str(entry.get("name") or "")
            path = f"{prefix}{name}"
            if entry.get("id") is None and depth < 4:
                total += _supabase_used_bytes(bucket, f"{path}/", depth + 1)
            else:
                total += int((entry.get("metadata") or {}).get("size") or 0)
        if len(rows) < 1000:
            return total
        offset += 1000


def filings_archive():
    """Return ``(label, put)`` for the configured PDF archive, else ``(None, None)``.

    Supabase Storage is preferred: the project already uses it, it needs no
    payment card, and the service key is already available to the ETL. Cloudflare
    R2 is used when R2_* is configured. With neither, PDFs stay in the runner
    cache and the parsed text still reaches Postgres, so answers keep working.

    The free plan has 1 GB of file storage, so the archive enforces two hard
    caps and stops storing rather than silently blowing the quota:

    * ``ARCHIVE_FILE_MAX_MB`` (default 10) — one oversized scan is skipped.
    * ``ARCHIVE_MAX_MB`` (default 700) — leaves ~300 MB of headroom for the
      database snapshots and future documents.

    A skipped PDF never loses its text: ``filings.parsed_text`` and the official
    BSE URL are already stored.
    """
    if env("ARCHIVE_PDFS", "1").lower() in ("0", "false", "no", "off"):
        info("PDF archiving disabled (ARCHIVE_PDFS=0); text still indexed")
        return None, None

    bucket = env("SUPABASE_STORAGE_BUCKET", "filings")
    file_cap_mb = float(env("ARCHIVE_FILE_MAX_MB", "10"))
    total_cap_mb = float(env("ARCHIVE_MAX_MB", "700"))
    file_cap = int(file_cap_mb * 1024 * 1024)
    total_cap = int(total_cap_mb * 1024 * 1024)

    if env("SUPABASE_URL") and env("SUPABASE_SERVICE_KEY"):
        try:
            _ensure_supabase_bucket(bucket)
            used = _supabase_used_bytes(bucket)
        except Exception as exc:  # noqa: BLE001
            warn(f"Supabase Storage unavailable ({exc}); trying R2 or local cache")
        else:
            def put(key: str, body: bytes, content_type: str) -> bool:
                nonlocal used
                size_mb = len(body) / 1048576
                if len(body) > file_cap:
                    warn(
                        f"archive skipped {key}: {size_mb:.1f} MB exceeds "
                        f"{file_cap_mb:.0f} MB per-file cap (text kept)"
                    )
                    return False
                if used + len(body) > total_cap:
                    warn(
                        f"archive full: {used / 1048576:.0f} MB of "
                        f"{total_cap_mb:.0f} MB used; {key} kept as text only"
                    )
                    return False
                _supabase_upload(bucket, key, body, content_type)
                used += len(body)
                return True

            info(
                f"filing archive: Supabase Storage bucket '{bucket}' · "
                f"{used / 1048576:.1f} MB of {total_cap_mb:.0f} MB used"
            )
            return f"supabase:{bucket}", put

    client = r2_client()
    if client is not None:
        def put(key: str, body: bytes, content_type: str) -> bool:
            # R2 shares the bucket with nothing else; keep the historical
            # `filings/` prefix there so existing objects stay addressable.
            return r2_upload(client, f"filings/{key}", body, content_type)

        return f"r2:{env('R2_BUCKET')}", put

    warn(
        "no filing archive configured (Supabase Storage or R2); "
        "PDFs stay in .cache/etl"
    )
    return None, None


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
