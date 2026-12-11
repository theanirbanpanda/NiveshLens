-- Pre-deploy audit: page-preserving filing ingestion.
--
-- `filings` stored only the joined text, so a downstream indexer could not
-- attach an honest page number to a chunk. `pages` keeps the per-page text as
-- produced by the parser; `documents` records which filing PDF (by sha256) has
-- already been indexed into `filing_chunks`, so the daily ETL is idempotent and
-- never re-embeds the same PDF.

alter table filings add column if not exists pages jsonb;

create table if not exists documents (
  sha256        text primary key,
  news_id       text,
  isin          text not null,
  ticker        text not null,
  doc_type      text,
  fiscal_period text,
  page_count    integer,
  chunk_count   integer not null default 0,
  source_url    text,
  source_title  text,
  indexed_at    timestamptz not null default now()
);

create index if not exists documents_isin_idx on documents (isin);
create index if not exists documents_ticker_idx on documents (ticker, indexed_at desc);
