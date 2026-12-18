-- Shared rate-limit and daily LLM budget counters.
-- Buckets are keyed by scope/IP-hash/window; raw IP addresses are never stored.
create table if not exists api_rate_limits (
  bucket text primary key,
  window_start timestamptz not null default now(),
  count integer not null default 0,
  updated_at timestamptz not null default now()
);

create index if not exists idx_api_rate_limits_updated_at
  on api_rate_limits (updated_at);
