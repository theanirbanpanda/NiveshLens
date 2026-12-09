-- NiveshLens schema · hardened baseline (2026-12)
--
-- Embedding dimension: 768 (Gemini gemini-embedding-001, MRL, L2-normalized),
-- stored as halfvec(768). This file is idempotent and is applied by the
-- precompute/ingest/autofetch scripts on every run.
--
-- The equivalent in-place upgrade lives in supabase/migrations/202612_hardening.sql.

create extension if not exists vector;

-- ─────────────────────────────────────────────────────────────────────────────
-- Canonical instrument master
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists instruments (
  isin              text primary key,
  nse_symbol        text,
  bse_scrip_code    text,
  company_name      text,
  asset_type        text not null default 'EQUITY'
                    check (asset_type in ('EQUITY', 'ETF', 'OTHER')),
  series            text,
  asm_gsm_flag      boolean not null default false,
  asm_gsm_category  text,
  updated_at        timestamptz not null default now()
);

create index if not exists instruments_nse_symbol_idx
  on instruments (upper(nse_symbol));
create index if not exists instruments_bse_idx
  on instruments (bse_scrip_code);

-- ─────────────────────────────────────────────────────────────────────────────
-- Exchange EOD prices
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists eod_prices (
  isin            text not null,
  trade_date      date not null,
  series          text,
  open            numeric(18, 4),
  high            numeric(18, 4),
  low             numeric(18, 4),
  close           numeric(18, 4),
  prev_close      numeric(18, 4),
  volume          bigint,
  turnover        numeric(20, 2),
  delivery_qty    bigint,
  delivery_pct    numeric(8, 4),
  adv_20d         numeric(20, 2),
  source          text not null default 'NSE',
  created_at      timestamptz not null default now(),
  primary key (isin, trade_date)
);

create index if not exists eod_prices_trade_date_idx
  on eod_prices (trade_date desc);
create index if not exists eod_prices_adv_idx
  on eod_prices (isin, trade_date desc) where adv_20d is not null;

-- ─────────────────────────────────────────────────────────────────────────────
-- XBRL fundamentals
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists company_fundamentals (
  isin             text not null,
  fiscal_period    text not null,
  period_end       date,
  revenue          numeric(20, 2),
  ebitda           numeric(20, 2),
  opm_pct          numeric(10, 4),
  pat              numeric(20, 2),
  eps              numeric(14, 4),
  cfo              numeric(20, 2),
  debt_to_equity   numeric(12, 4),
  promoter_pct     numeric(8, 4),
  pledge_pct       numeric(8, 4),
  source           text not null,
  source_url       text,
  raw              jsonb,
  updated_at       timestamptz not null default now(),
  primary key (isin, fiscal_period)
);

-- ─────────────────────────────────────────────────────────────────────────────
-- Filing chunks (halfvec + contextual header + generated FTS)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists filing_chunks (
  id                 bigserial primary key,
  ticker             text not null,
  quarter            text not null,
  page_number        integer not null check (page_number >= 1),
  chunk_index        integer not null,
  content            text not null,
  embedding          halfvec(768) not null,
  last_accessed_at   timestamptz not null default now()
);

alter table filing_chunks
  add column if not exists isin               text,
  add column if not exists doc_id             text,
  add column if not exists doc_type           text,
  add column if not exists fiscal_period      text,
  add column if not exists contextual_content text;

do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_name = 'filing_chunks'
       and column_name = 'embedding'
       and udt_name = 'vector'
  ) then
    execute 'drop index if exists filing_chunks_embedding_idx';
    execute 'alter table filing_chunks alter column embedding type halfvec(768) using embedding::halfvec(768)';
  end if;
end $$;

alter table filing_chunks
  add column if not exists fts tsvector
  generated always as (
    to_tsvector('english', coalesce(contextual_content, content))
  ) stored;

create unique index if not exists filing_chunks_natural_key
  on filing_chunks (ticker, quarter, page_number, chunk_index);
create index if not exists filing_chunks_ticker_idx
  on filing_chunks (ticker);
create index if not exists filing_chunks_scope_idx
  on filing_chunks (isin, doc_type, fiscal_period);
create index if not exists filing_chunks_fts_idx
  on filing_chunks using gin (fts);
-- No global HNSW index: retrieval is ISIN-scoped and uses an exact scan.
drop index if exists filing_chunks_embedding_idx;

-- ─────────────────────────────────────────────────────────────────────────────
-- Index closes (real NSE index values)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists index_closes (
  index_name    text not null,
  trade_date    date not null,
  open          numeric(18, 4),
  high          numeric(18, 4),
  low           numeric(18, 4),
  close         numeric(18, 4) not null,
  points_change numeric(14, 4),
  change_pct    numeric(10, 4),
  pe            numeric(12, 4),
  pb            numeric(12, 4),
  div_yield     numeric(10, 4),
  primary key (index_name, trade_date)
);

create index if not exists index_closes_date_idx
  on index_closes (trade_date desc);

-- ─────────────────────────────────────────────────────────────────────────────
-- Regulation 30/32 filings, R2 key and tiered parsed text
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists filings (
  news_id        text primary key,
  isin           text not null,
  bse_scrip_code text,
  category       text,
  subject        text,
  filing_at      timestamptz,
  pdf_url        text,
  r2_key         text,
  sha256         text,
  page_count     integer,
  char_count     integer,
  parse_tier     text check (parse_tier in ('pypdf', 'llamaparse', 'unparsed')),
  parsed_text    text,
  updated_at     timestamptz not null default now()
);

create index if not exists filings_isin_date_idx
  on filings (isin, filing_at desc);

-- ─────────────────────────────────────────────────────────────────────────────
-- Indexed-stock metadata + LRU
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists indexed_stocks (
  ticker            text primary key,
  company           text,
  quarter           text,
  title             text,
  source_url        text,
  source_kind       text,
  pages             integer,
  chunk_count       integer not null default 0,
  fundamentals      jsonb,
  filings           jsonb,
  status            text not null default 'indexed',
  last_accessed_at  timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists indexed_stocks_lru_idx
  on indexed_stocks (last_accessed_at desc);

create table if not exists brief_cache (
  ticker      text primary key,
  quarter     text,
  payload     jsonb not null,
  updated_at  timestamptz not null default now()
);

create index if not exists brief_cache_updated_idx
  on brief_cache (updated_at desc);

create table if not exists user_feedback (
  id           bigserial primary key,
  ticker       text not null,
  quarter      text,
  helpful      boolean not null,
  note         text,
  page_number  integer,
  created_at   timestamptz not null default now()
);

create index if not exists user_feedback_ticker_idx
  on user_feedback (ticker, created_at desc);

-- ─────────────────────────────────────────────────────────────────────────────
-- Telemetry + query cache
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists telemetry_runs (
  id               bigserial primary key,
  run_at           timestamptz not null default now(),
  route            text,
  provider         text,
  model            text,
  latency_ms       integer,
  tokens_in        integer,
  tokens_out       integer,
  fallback_hop     integer,
  verifier_status  text,
  degraded         boolean not null default false,
  detail           jsonb
);

create index if not exists telemetry_runs_run_at_idx
  on telemetry_runs (run_at desc);

create or replace function cleanup_telemetry(days integer default 30)
returns integer
language plpgsql
as $$
declare
  removed integer;
begin
  delete from telemetry_runs where run_at < now() - make_interval(days => days);
  get diagnostics removed = row_count;
  return removed;
end;
$$;

create table if not exists query_cache (
  id             bigserial primary key,
  isin           text not null,
  question_hash  text not null,
  question       text not null,
  embedding      halfvec(768) not null,
  answer         jsonb not null,
  provider       text,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null default now() + interval '14 days',
  unique (isin, question_hash)
);

create index if not exists query_cache_isin_idx
  on query_cache (isin, expires_at desc);

-- ─────────────────────────────────────────────────────────────────────────────
-- Functions
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function trim_filing_corpus(max_stocks integer default 300)
returns integer
language plpgsql
as $$
declare
  removed integer;
begin
  with doomed as (
    select ticker from indexed_stocks
    order by last_accessed_at desc
    offset max_stocks
  ), del_chunks as (
    delete from filing_chunks where ticker in (select ticker from doomed) returning 1
  ), del_briefs as (
    delete from brief_cache where ticker in (select ticker from doomed) returning 1
  ), del_stocks as (
    delete from indexed_stocks where ticker in (select ticker from doomed) returning 1
  )
  select count(*) into removed from del_stocks;

  return removed;
end;
$$;

create or replace function match_query_cache(
  target_isin text,
  query_embedding halfvec(768),
  min_similarity float default 0.95
)
returns table (
  id bigint,
  question text,
  answer jsonb,
  provider text,
  similarity double precision
)
language sql
stable
as $$
  select
    c.id,
    c.question,
    c.answer,
    c.provider,
    1 - (c.embedding <=> query_embedding) as similarity
  from query_cache c
  where c.isin = target_isin
    and c.expires_at > now()
    and 1 - (c.embedding <=> query_embedding) >= min_similarity
  order by c.embedding <=> query_embedding
  limit 1;
$$;

create or replace function hybrid_search_chunks(
  query_text      text,
  query_embedding halfvec(768),
  target_isins    text[],
  match_count     integer default 10,
  w_vec           float default 0.6,
  w_fts           float default 0.4
)
returns table (
  id                 bigint,
  ticker             text,
  isin               text,
  quarter            text,
  doc_type           text,
  page_number        integer,
  chunk_index        integer,
  content            text,
  contextual_content text,
  doc_id             text,
  score              double precision,
  vec_rank           integer,
  fts_rank           integer
)
language sql
stable
as $$
  with vec as (
    select f.id,
           row_number() over (order by f.embedding <=> query_embedding)::int as r_vec
    from filing_chunks f
    where f.isin = any(target_isins)
      and f.embedding is not null
    order by f.embedding <=> query_embedding
    limit greatest(match_count * 4, 40)
  ),
  fts as (
    select f.id,
           row_number() over (
             order by ts_rank_cd(f.fts, websearch_to_tsquery('english', query_text)) desc
           )::int as r_fts
    from filing_chunks f
    where f.isin = any(target_isins)
      and query_text <> ''
      and f.fts @@ websearch_to_tsquery('english', query_text)
    order by ts_rank_cd(f.fts, websearch_to_tsquery('english', query_text)) desc
    limit greatest(match_count * 4, 40)
  ),
  merged as (
    select coalesce(v.id, t.id) as id,
           v.r_vec,
           t.r_fts,
           (
             w_vec / (60.0 + coalesce(v.r_vec, 1000000)) +
             w_fts / (60.0 + coalesce(t.r_fts, 1000000))
           )::double precision as score
    from vec v
    full outer join fts t on v.id = t.id
  )
  select
    f.id,
    f.ticker,
    f.isin,
    f.quarter,
    f.doc_type,
    f.page_number,
    f.chunk_index,
    f.content,
    f.contextual_content,
    f.doc_id,
    m.score,
    m.r_vec,
    m.r_fts
  from merged m
  join filing_chunks f on f.id = m.id
  order by m.score desc
  limit match_count;
$$;

create or replace function match_filing_chunks(
  query_embedding halfvec(768),
  match_ticker text,
  match_count integer default 8
)
returns table (
  id bigint,
  ticker text,
  quarter text,
  page_number integer,
  chunk_index integer,
  content text,
  similarity double precision
)
language sql
stable
as $$
  select
    f.id,
    f.ticker,
    f.quarter,
    f.page_number,
    f.chunk_index,
    f.content,
    (1 - (f.embedding <=> query_embedding))::double precision as similarity
  from filing_chunks f
  where f.ticker = match_ticker
  order by f.embedding <=> query_embedding
  limit match_count;
$$;

grant execute on function hybrid_search_chunks(text, halfvec, text[], integer, float, float)
  to anon, authenticated, service_role;
grant execute on function match_filing_chunks(halfvec, text, integer)
  to anon, authenticated, service_role;
grant execute on function match_query_cache(text, halfvec, float)
  to anon, authenticated, service_role;
grant execute on function trim_filing_corpus(integer)
  to service_role;
grant execute on function cleanup_telemetry(integer)
  to service_role;
