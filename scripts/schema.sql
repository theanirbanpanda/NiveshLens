begin;

create extension if not exists vector;

create table if not exists documents (
  id          bigserial primary key,
  ticker      text not null unique,
  company     text not null,
  title       text not null,
  quarter     text not null,
  source_url  text not null,
  pages       integer not null default 0,
  credits     numeric(10,2) not null default 0,
  checksum    text not null,
  parsed_at   timestamptz not null default now()
);

create table if not exists chunks (
  id           bigserial primary key,
  document_id  bigint not null references documents(id) on delete cascade,
  ticker       text not null,
  page_number  integer not null,
  chunk_index  integer not null,
  content      text not null,
  embedding    vector(768) not null
);

create index if not exists chunks_ticker_idx on chunks (ticker);
create index if not exists chunks_embedding_idx on chunks using hnsw (embedding vector_cosine_ops);

commit;
