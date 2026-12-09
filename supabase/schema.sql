-- NiveshLens Phase 1 schema (verified embedding dimension: 768)
-- Gemini embedding model: gemini-embedding-001, outputDimensionality = 768.

create extension if not exists vector;

create table if not exists filing_chunks (
  id           bigserial primary key,
  ticker       text not null,
  quarter      text not null,
  page_number  integer not null check (page_number >= 1),
  chunk_index  integer not null,
  content      text not null,
  embedding    vector(768) not null
);

-- Natural key for idempotent upserts during ingestion.
create unique index if not exists filing_chunks_natural_key
  on filing_chunks (ticker, quarter, page_number, chunk_index);

create index if not exists filing_chunks_ticker_idx
  on filing_chunks (ticker);

create index if not exists filing_chunks_embedding_idx
  on filing_chunks using hnsw (embedding vector_cosine_ops);

-- Cosine-similarity retrieval, restricted to one ticker so an answer about
-- one company can never be assembled from another company's transcript.
create or replace function match_filing_chunks(
  query_embedding vector(768),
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
    1 - (f.embedding <=> query_embedding) as similarity
  from filing_chunks f
  where f.ticker = match_ticker
  order by f.embedding <=> query_embedding
  limit match_count;
$$;

grant execute on function match_filing_chunks(vector, text, integer)
  to anon, authenticated, service_role;
