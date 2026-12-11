-- NiveshLens features v1 · 2026-12
--
-- Contagion X-Ray (citation-locked dependency graphs), SEBI Reg-32 IPO
-- proceeds/lock-in overhang, management promise ledger, and the public eval
-- observatory snapshots. Every statement is idempotent.
--
-- Run with:  npx tsx scripts/apply-migration.ts
-- Mirrored in supabase/schema.sql for a cold bootstrap.

create extension if not exists vector;
create extension if not exists pgcrypto;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Company dependency graph (one row per ISIN + fiscal period + source doc)
--    edges_json is an array of typed, verbatim-locked edges. The count columns
--    are written by the extractor after its substring verification pass.
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists company_risk_graph (
  isin                text not null,
  fiscal_period       text not null,
  source_doc_id       text not null,
  edges_json          jsonb not null default '[]'::jsonb,
  verified_edge_count integer not null default 0,
  dropped_edge_count  integer not null default 0,
  updated_at          timestamptz not null default now(),
  primary key (isin, fiscal_period, source_doc_id)
);

create index if not exists company_risk_graph_isin_idx
  on company_risk_graph (isin);
create index if not exists company_risk_graph_updated_idx
  on company_risk_graph (updated_at desc);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. SEBI Reg-32 IPO proceeds utilisation (Annex A rows)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists ipo_proceeds_utilization (
  id                      bigserial primary key,
  isin                    text not null,
  fiscal_period           text not null,
  source_doc_id           text not null,
  object_name             text not null,
  original_allocation_cr  numeric(18, 2),
  revised_allocation_cr   numeric(18, 2),
  utilized_cumulative_cr  numeric(18, 2),
  unutilized_cr           numeric(18, 2),
  deviation_flag          boolean not null default false,
  monitoring_agency_remarks text,
  updated_at              timestamptz not null default now(),
  unique (isin, fiscal_period, source_doc_id, object_name)
);

create index if not exists ipo_proceeds_utilization_isin_idx
  on ipo_proceeds_utilization (isin);
create index if not exists ipo_proceeds_utilization_period_idx
  on ipo_proceeds_utilization (isin, fiscal_period desc);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. IPO lock-in / unlock overhang events
--    date_source distinguishes an exchange listing circular from a SEBI T+3
--    estimate so the UI can badge the provenance honestly.
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists ipo_lockins (
  id                bigserial primary key,
  isin              text not null,
  listing_date      date,
  unlock_date       date not null,
  unlock_type       text not null,
  unlocking_shares  bigint,
  equity_pct        numeric(8, 4),
  date_source       text not null
                    check (date_source in ('exchange_notice', 'sebi_t3_estimate')),
  source_note       text,
  source_url        text,
  updated_at        timestamptz not null default now(),
  unique (isin, unlock_date, unlock_type)
);

create index if not exists ipo_lockins_isin_idx
  on ipo_lockins (isin);
create index if not exists ipo_lockins_unlock_date_idx
  on ipo_lockins (unlock_date);

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Management promise ledger (hard commitments vs soft aspirations)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists management_promises (
  id                    uuid primary key default gen_random_uuid(),
  isin                  text not null,
  fiscal_period         text not null,
  filing_date           date,
  commitment_type       text not null
                        check (commitment_type in ('hard_commitment', 'soft_aspiration')),
  metric                text not null,
  target_value_or_milestone text not null,
  target_period         text,
  speaker               text,
  verbatim_quote        text not null,
  doc_id                text not null,
  page_number           integer not null,
  audit_status          text not null default 'pending'
                        check (audit_status in (
                          'pending', 'delivered', 'missed', 'timeline_slipped',
                          'revised_down', 'quietly_dropped'
                        )),
  audit_delta_pct       numeric(10, 4),
  audit_evidence_quote  text,
  audit_evidence_doc_id text,
  audit_evidence_page_number integer,
  updated_at            timestamptz not null default now(),
  unique (isin, fiscal_period, doc_id, page_number, verbatim_quote)
);

create index if not exists management_promises_isin_idx
  on management_promises (isin);
create index if not exists management_promises_status_idx
  on management_promises (isin, audit_status);

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Public eval observatory snapshot (written by scripts/eval-observatory.ts)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists eval_snapshots (
  id                   bigserial primary key,
  isin                 text,
  run_at               timestamptz not null default now(),
  suite_version        text not null,
  golden_50_json       jsonb not null,
  ablation_json        jsonb not null,
  redteam_30_json      jsonb not null,
  kill_criteria_passed boolean not null
);

alter table eval_snapshots add column if not exists isin text;
create index if not exists eval_snapshots_isin_idx
  on eval_snapshots (isin);
create index if not exists eval_snapshots_run_at_idx
  on eval_snapshots (run_at desc);
