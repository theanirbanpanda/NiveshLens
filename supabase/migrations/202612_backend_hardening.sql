-- Backend hardening · 2026-12
-- Retry metadata for on-demand ingestion so a transient PDF/network failure
-- never downgrades a previously indexed stock. Idempotent.

alter table indexed_stocks add column if not exists last_error text;
alter table indexed_stocks add column if not exists retry_after timestamptz;
