"""Run the full exchange-native ETL in dependency order.

    1. scrip master  (identity map: ISIN + symbols + surveillance)
    2. bhavcopy      (EOD prices, delivery, index closes)
    3. XBRL          (reported fundamentals)
    4. filings       (Reg-30/32 PDFs, R2, tiered text)

A failure in one step is reported but does not stop the remaining steps unless
ETL_STRICT=1. Every step is idempotent, so a partial run is safe to repeat.
"""

from __future__ import annotations

import subprocess
import sys
import time

from common import ROOT, env, info, load_env

STEPS = [
    ("scrip master", ["sync_scrip_master.py"]),
    ("bhavcopy", ["sync_bhavcopy.py"]),
    ("xbrl", ["sync_xbrl.py", "--limit", env("XBRL_LIMIT", "80") or "80"]),
    ("filings", ["sync_filings.py", "--days", env("FILINGS_LOOKBACK_DAYS", "3") or "3"]),
]


def main() -> int:
    load_env()
    strict = env("ETL_STRICT", "0") == "1"
    results: list[tuple[str, int, float]] = []

    for name, args in STEPS:
        started = time.time()
        info(f"=== {name} ===")
        proc = subprocess.run(
            [sys.executable, str(ROOT / "etl" / args[0]), *args[1:]],
            cwd=ROOT,
        )
        elapsed = time.time() - started
        results.append((name, proc.returncode, elapsed))
        if proc.returncode != 0 and strict:
            break

    info("=== summary ===")
    for name, code, elapsed in results:
        info(f"{name:14s} {'ok' if code == 0 else f'failed ({code})':10s} {elapsed:6.1f}s")

    failed = [r for r in results if r[1] != 0]
    return 1 if failed and strict else 0


if __name__ == "__main__":
    sys.exit(main())
