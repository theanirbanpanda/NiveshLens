# NiveshLens

**Own your stocks with open eyes.**

AI portfolio risk checkup and citation-backed earnings radar for Indian retail investors — zero stock tips, zero guesswork.

## What it does

1. **Portfolio checkup** — upload a holdings export from Zerodha, Groww, Dhan, INDmoney, Upstox, Angel One or any other broker (`.xlsx`, `.xls`, `.ods`, `.csv`), or load the anonymised sample. The file is read into one canonical in-memory template; nothing is stored and a reload/exit clears it. All rupee figures are deterministic arithmetic on the parsed quantities and prices.
2. **Concentration and stress** — sector weights, HHI band, single-stock/sector flags, and a 15% sector-drop stress test.
3. **Earnings radar** — for tickers whose NSE earnings-call transcript is indexed, two agents (Growth and Risk) run in parallel over page-bounded chunks in Supabase pgvector. Every displayed bullet carries a verbatim quote and the page it came from.
4. **Grounded Ask Box** — per-stock factual questions and free-form portfolio questions. Portfolio arithmetic (total value, invested amount, P&L, top holdings, sector/stock exposure, ETFs, concentration) answers deterministically from the uploaded holdings; per-stock filing answers without a verified quote are withheld.
5. **Contagion X-ray** — zero-LLM true-economic exposure, five macro shocks, and deterministic ETF bypass (gold/silver → bullion, index ETFs → Nifty beta).
6. **IPO accountability** — SEBI Reg-32 Annex A utilisation reconciled to ±0.5%, plus exchange-notice lock-in tranches and ADV-based overhang.
7. **Promise vs delivery** — hard commitments and soft aspirations kept separate; a promise is never marked missed without a later filing.
8. **FY26–27 tax math** — STCG 20.8%, LTCG 13% (12.5% + 4% cess) above ₹1.25L, short-term-loss set-off against STCG then LTCG, STT-netted harvesting, non-equity commodity ETF exclusion, no advice.
9. **Sample workspace** — one click loads a real Kite holdings export from `public/sample-zerodha.xlsx` with the Client ID masked to `SAMPLE-KITE`, parsed through the same `POST /api/analyze-portfolio` path as an upload and labelled `SAMPLE PORTFOLIO` in the identity bar.
10. **Public eval report** — `/evals` renders the artefact written by `npm run eval` and the 50-case `npm run eval:observatory`: kill criteria, retrieval/model ablations, a 30-probe red team and a ₹/MAU calculator.

## Non-negotiables encoded in the code

- **No model does maths.** `lib/riskEngine.ts` is the only producer of money/risk numbers. The model only extracts quotes.
- **No quote, no bullet.** `lib/verify.ts` accepts a quote only if it is a literal substring of the retrieved chunk (after whitespace/typography normalisation, with a punctuation-insensitive fallback for OCR artefacts). Page numbers come from the chunk, never from the model; a wrong model page is corrected and counted.
- **Hard SEBI guardrail.** `lib/guardrail.ts` blocks buy/sell/hold/target-price/stop-loss intent before retrieval and redirects to factual output.
- **Deterministic absence gate.** Before any answer call, `lib/agents.ts` checks whether the question's content words actually appear in the retrieved excerpts. If fewer than half do, it returns "Not found in the retrieved excerpts." instead of letting a model pattern-match an unrelated sentence.
- **No mocked fallbacks.** `lib/llm.ts` tries `gemini-3.5-flash-lite` → Groq `openai/gpt-oss-120b` → OpenRouter `nvidia/nemotron-3-ultra-550b-a55b:free`, validating each hop with Zod. If all three fail, the API returns an honest error instead of an invented answer.
- **Broker isolation.** Only `lib/parser.ts` and `lib/portfolioAdapters.ts` read broker files. Every risk, tax, contagion and Ask path operates on the single canonical portfolio schema in `lib/portfolioSchema.ts`; raw broker rows never reach downstream logic.

## Broker-agnostic import (in-memory canonical template)

Every source — the bundled sample or any uploaded broker file — is normalised into the same `ParsedPortfolio` (`schemaVersion: 1`) before any maths runs:

- **Holdings shape:** `symbol, isin, sector, qty, avgPrice, ltp, investedValue, currentValue, pnl, pnlPct, isEtf` (optional `qtyLongTerm`, `reportedPnl`), Zod-validated at the import boundary.
- **Flexible source adapters:** `.xlsx`, `.xls`, `.ods` and `.csv`; broker-neutral header aliases plus broker detection for Zerodha, Groww, Dhan, INDmoney, Upstox and Angel One; handles title/summary rows, two-row grouped headers, ₹/comma/parentheses/Indian-unit numbers, footer totals, duplicate rows (aggregated), broken rows (skipped with warnings), missing quantity/price/value columns derived from the others, and legacy or mislabeled extensions.
- **Opaque files:** if aliases cannot identify the columns, the UI's one-tap column confirmation or privacy-safe model inference (header names + value shapes only, no cell contents) maps them; unknown broker CSV/XLSX never needs a fixed layout.
- **Company-name resolution:** ISIN wins, then NSE symbol, then cleaned company name against the instrument master.
- **No persistence:** the canonical document exists only during the request and in browser workspace memory; there is no portfolio table or storage write, and clearing/reloading/session exit empties it. The sample is a real masked Kite file that enters the exact same pipeline.

## Stack

Next.js 16 (App Router) · TypeScript · Tailwind CSS 4 · Supabase Postgres + pgvector · LlamaParse v2 · Gemini embeddings (768d).

## Local setup

```bash
npm install
cp .env.example .env.local   # fill in the keys
```

Required environment variables: `DATABASE_URL`, `LLAMA_CLOUD_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` (model IDs are optional and default to the locked chain). `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` are accepted for parity with the Supabase project; the server connects through `DATABASE_URL`.

Public API routes are protected by DB-backed per-IP minute/day limits and shared daily request budgets. On Vercel, outbound model calls are also bounded by a shared daily call budget (`LLM_DAILY_CALL_CAP`, default 800; per-provider overrides `LLM_DAILY_CALL_CAP_GEMINI`, `_GROQ`, `_OPENROUTER`, `_CLOUDFLARE`). Local scripts and GitHub Actions ETL are outside that budget unless `LLM_BUDGET_ENFORCE=1` is set; `RATE_LIMIT_DISABLED=1` and `LLM_BUDGET_DISABLED=1` are explicit local escape hatches.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Local app |
| `npm run build` | Production build |
| `npm run ingest` | Parse `data/pdfs/*.pdf` with LlamaParse, chunk per page, embed, upsert into pgvector. Idempotent by content checksum; parse output is cached in `.eval-cache/`. |
| `npm run verify:phase1` | Parses `$LOCAL_HOLDINGS_FILE` (falling back to `./public/sample-zerodha.xlsx`), asserts zero NaNs, prints the risk summary, live-verifies the 768-dim embedding and runs a real pgvector query. |
| `npm run eval` | Runs the 27-case dataset (`evals/dataset.json`) and writes `evals/results.json` (served by `/evals`). |
| `npm run eval:observatory` | Runs the 50-case gate (`evals/golden-50.json`), 3-arm retrieval and provider-isolated model ablations, the 30-probe red team (`evals/redteam-30.json`), kill criteria and the MAU calculator; writes `data/evals-latest.json` and appends `eval_snapshots`. |
| `npm run test:features` | Deterministic Prompt 2 gate: contagion shock arithmetic, ETF bypass, quote drop, Reg-32 ±0.5%, T+3 estimate, overhang, promise classification, absence detection and FY26–27 tax math. |
| `npm run test:imports` | Deterministic broker-import gate: canonical template across Zerodha sample, Groww/Dhan/INDmoney/generic files, grouped headers, legacy `.xls`, mislabeled CSV, duplicate/broken rows and manual mapping. |
| `npm run test:hardening` | Prompt 1 hardening gate (indexes, verification, SEBI/IPI, latency). |
| `npm run test:mcp` | Stateless MCP smoke test: initialize, `tools/list`, a real DB-backed tool call, bad-input/unknown-method handling and the optional Bearer guard. |
| `npm run check:parser` | Parses the local fixture and prints the deterministic risk report. |
| `npx tsx scripts/ingest-from-filings.ts` | Index freshly-synced Reg-30/32 filings: page-preserving chunks, contextual header, Gemini `gemini-embedding-001` (768-d) embeddings, idempotent by PDF `sha256`. |
| `npx tsx scripts/backfill-contextual.ts` | Backfill the deterministic company / doc-type / quarter / page header into `filing_chunks.contextual_content`. |
| `npx tsx scripts/ingest-watchlist.ts --symbols=A,B` | Run the on-demand discovery pipeline for a watchlist and print real coverage; unavailable symbols are reported, never fabricated. |


The `daily-etl` GitHub Actions workflow runs on weekdays at 08:30 and 19:30 IST (plus manual dispatch): Python filing/price sync, then `ingest-from-filings` → `backfill-contextual` → risk graph → Reg-32 → promises → brief precompute on Node 22 (PDF.js in `unpdf` needs the `Iterator` global, absent on Node 20).

Filing PDFs are archived to **Supabase Storage** (`SUPABASE_URL` + `SUPABASE_SERVICE_KEY`, private `filings` bucket, created on first use). That needs no payment card and no extra account. The free plan includes 1 GB, so the ETL enforces two caps and skips storage instead of silently exceeding the quota: `ARCHIVE_FILE_MAX_MB` (default 10, per PDF) and `ARCHIVE_MAX_MB` (default 700, total). A skipped PDF still keeps its parsed text, page map and official BSE URL. Set `ARCHIVE_PDFS=0` to disable PDF archiving entirely. Cloudflare R2 (10 GB free, card required) is still supported as a fallback when `R2_*` is present.

Daily prices apply `PRICE_RETENTION_DAYS` (default 90; `0` keeps everything). The free Postgres plan is 500 MB and the app only reads the latest close plus the last 20 sessions, so unbounded history would exhaust the database long before the PDF archive matters. The prune count is printed on every run.

## API

- `POST /api/analyze-portfolio` — multipart `file` (`.xlsx`, `.xls`, `.ods`, `.csv`) → canonical holdings + risk report + index coverage. The file is processed in memory only and never stored.
- `POST /api/stock-brief` — `{ ticker }` → verified Growth/Risk bullets, dropped-quote counts.
- `POST /api/ask` — `{ ticker, question }` → grounded answer + verified citations.
- `POST /api/ask-portfolio` — `{ question, holdings }` → cross-holding answer with an amber `Unverified` badge when the post-generation verifier flags a claim.
- `POST /api/contagion` — `{ holdings }` → true-economic clusters and five deterministic shocks.
- `POST /api/ipo-accountability` — `{ holdings }` → Reg-32 utilisation reconciliation and lock-in overhang.
- `POST /api/promise-ledger` — `{ holdings }` → promise status by company, with source pages.
- `GET /api/evals` — serves `evals/results.json`.
- `GET /api/observatory` — serves `data/evals-latest.json` (404 until the observatory has run).
- `POST /api/mcp` — read-only MCP server (stateless Streamable HTTP, JSON-RPC 2.0). Four DB-only tools: hidden exposure, IPO accountability, promise audit and verified filing search. No model, crawl or broker credential is used.

## MCP

The header's **MCP Server** panel shows the exact endpoint and copy-paste configs for Claude Code, Cursor, VS Code and stdio-only clients. `POST /api/mcp` implements `initialize`, `tools/list`, `tools/call` and `ping`; notifications return `202`. Set `NIVESHLENS_MCP_TOKEN` to require `Authorization: Bearer <token>` — when unset, production fails closed (`MCP_REQUIRE_TOKEN=1` enforces the same locally) while plain local dev remains open for convenience. Every tool call is a Postgres read that carries page-level citations; unindexed symbols return `status: "unindexed"` rather than an estimate.

## Corpus

The seeded corpus contains one quarter of NSE earnings-call transcripts or investor decks for ten tickers — ASIANPAINT, ATHERENERG, PINELABS, TCS, HDFCBANK, INFY, ITC, RELIANCE, TRENT and KPITTECH — downloaded from NSE/Screener sources into `data/pdfs/`. The manifest in `scripts/corpus-manifest.json` records each source URL; `supabase/schema.sql` creates `filing_chunks` and the ticker-restricted `match_filing_chunks` RPC. Holdings without an indexed transcript are badged in the UI and generate no brief — never a hallucinated one. ETFs are excluded from sector maths and badged as having no earnings call; gold/silver ETFs still receive a deterministic bullion edge in the contagion engine.

## Disclaimer

NiveshLens is a research and education tool. It is not a SEBI-registered investment adviser and does not provide buy, sell or hold recommendations, target prices or return projections.
