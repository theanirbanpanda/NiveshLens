-- Announcement cache for the live BSE corporate-filings feed.
--
-- The API writes one row per (scrip_code, window) with a 30-minute TTL. The
-- table is additive and idempotent; the feed degrades to an in-process cache
-- when it is absent.

create table if not exists announcement_cache (
  scrip_code  text    not null,
  days        integer not null check (days in (7, 30, 90)),
  payload     jsonb   not null,
  fetched_at  timestamptz not null default now(),
  primary key (scrip_code, days)
);

create index if not exists announcement_cache_fetched_idx
  on announcement_cache (fetched_at desc);
