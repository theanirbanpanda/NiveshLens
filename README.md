# NiveshLens

**Own your stocks with open eyes.**

AI portfolio risk checkup and citation-backed earnings radar for Indian retail investors — zero stock tips, zero guesswork.

## What it does

1. **Portfolio checkup** — upload a Zerodha holdings `.xlsx` (or load the anonymised sample). The file is parsed in memory; nothing is stored. All rupee figures are deterministic arithmetic on the parsed quantities and prices.
2. **Concentration and stress** — sector weights, HHI band, single-stock/sector flags, and a 15% sector-drop stress test.
3. **Earnings radar** — for tickers whose NSE earnings-call transcript is indexed, two agents (Growth and Risk) run in parallel over page-bounded chunks in Supabase pgvector. Every displayed bullet carries a verbatim quote and the page it came from.
4. **Grounded Ask Box** — per-stock factual questions. An answer without a verified quote is withheld.
5. **Public eval report** — `/evals` renders the artefact written by `npm run eval`: citation accuracy, hallucination avoidance, SEBI refusal rate, latency and marginal cost.

## Non-negotiables encoded in the code

- **No model does maths.** `lib/riskEngine.ts` is the only producer of money/risk numbers. The model only extracts quotes.
- **No quote, no bullet.** `lib/verify.ts` accepts a quote only if it is a literal substring of the retrieved chunk (after whitespace/typography normalisation, with a punctuation-insensitive fallback for OCR artefacts). Page numbers come from the chunk, never from the model; a wrong model page is corrected and counted.
- **Hard SEBI guardrail.** `lib/guardrail.ts` blocks buy/sell/hold/target-price/stop-loss intent before retrieval and redirects to factual output.
- **Deterministic absence gate.** Before any answer call, `lib/agents.ts` checks whether the question's content words actually appear in the retrieved excerpts. If fewer than half do, it returns "Not mentioned in this quarter's filing" instead of letting a model pattern-match an unrelated sentence.
- **No mocked fallbacks.** `lib/llm.ts` tries `gemini-3.5-flash-lite` → Groq `openai/gpt-oss-120b` → OpenRouter `nvidia/nemotron-3-ultra-550b-a55b:free`, validating each hop with Zod. If all three fail, the API returns an honest error instead of an invented answer.
- **Broker isolation.** Only `lib/parser.ts` knows the Zerodha layout.

## Stack

Next.js 16 (App Router) · TypeScript · Tailwind CSS 4 · Supabase Postgres + pgvector · LlamaParse v2 · Gemini embeddings (768d).

## Local setup

```bash
npm install
cp .env.example .env.local   # fill in the keys
```

Required environment variables: `DATABASE_URL`, `LLAMA_CLOUD_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` (model IDs are optional and default to the locked chain). `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` are accepted for parity with the Supabase project; the server connects through `DATABASE_URL`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Local app |
| `npm run build` | Production build |
| `npm run ingest` | Parse `data/pdfs/*.pdf` with LlamaParse, chunk per page, embed, upsert into pgvector. Idempotent by content checksum; parse output is cached in `.eval-cache/`. |
| `npm run verify:phase1` | Parses `./holdings-MMV507 (1).xlsx` (16 holdings, zero NaNs), prints the risk summary, live-verifies the 768-dim embedding and runs a real pgvector query. |
| `npm run eval` | Runs the 25-case dataset (`evals/dataset.json`) and writes `evals/results.json` (served by `/evals`). |
| `npm run check:parser` | Parses the local fixture and prints the deterministic risk report. |

## API

- `POST /api/analyze-portfolio` — multipart `file` (`.xlsx`) → holdings + risk report + index coverage.
- `POST /api/stock-brief` — `{ ticker }` → verified Growth/Risk bullets, dropped-quote counts.
- `POST /api/ask` — `{ ticker, question }` → grounded answer + verified citations.
- `GET /api/evals` — serves `evals/results.json`.

## Corpus

The demo corpus contains Q2 FY27 NSE earnings-call transcripts for ASIANPAINT, ATHERENERG, PINELABS, TCS and HDFCBANK, downloaded from NSE/Screener sources into `data/pdfs/`. The manifest in `scripts/corpus-manifest.json` records each source URL; `supabase/schema.sql` creates `filing_chunks` and the ticker-restricted `match_filing_chunks` RPC. Holdings without an indexed transcript are badged in the UI and generate no brief — never a hallucinated one. ETFs are excluded from sector maths and badged as having no earnings call.

## Disclaimer

NiveshLens is a research and education tool. It is not a SEBI-registered investment adviser and does not provide buy, sell or hold recommendations, target prices or return projections.
