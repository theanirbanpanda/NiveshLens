"use client";

import type { PortfolioResult } from "@/lib/uiTypes";
import { PortfolioAnswerText } from "./PortfolioAnswerText";

const CHIPS = [
  "What are the biggest shared risks?",
  "Which holding drives my returns most?",
  "Should I sell my worst performer?",
];

/**
 * Grounded portfolio Q&A. Advice prompts are refused before generation;
 * unsupported answers are withheld. Provider/latency live under Details so the
 * answer itself stays the focus.
 */
export function AskPanel({
  question,
  setQuestion,
  asking,
  result,
  error,
  errorKind,
  onSubmit,
  onChip,
  onOpen,
}: {
  question: string;
  setQuestion: (q: string) => void;
  asking: boolean;
  result: PortfolioResult | null;
  error: string | null;
  errorKind: "db" | "generic";
  onSubmit: (e?: React.FormEvent) => void;
  onChip: (chip: string) => void;
  onOpen: (ticker: string) => void;
}) {
  const meta =
    result && (result.provider || result.latencyMs !== undefined || result.verification)
      ? [
          result.provider,
          result.latencyMs !== undefined ? `${result.latencyMs} ms` : null,
          result.verification
            ? `${result.verification.verified_claims} verified / ${result.verification.citations_checked} cited`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;

  return (
    <section className="surface-card rounded-2xl p-5 sm:p-6">
      <h1 className="text-xl font-semibold tracking-tight text-main">Ask AI</h1>
      <p className="mt-1 text-sm leading-relaxed text-sub">
        Grounded in your uploaded holdings and indexed exchange filings. Answers cite their sources and refuse stock
        tips.
      </p>

      <form onSubmit={onSubmit} className="mt-4 flex flex-col gap-2 sm:flex-row">
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={500}
          placeholder="e.g. What are the biggest shared risks?"
          className="input-clean min-h-11 min-w-0 flex-1 rounded-xl px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={asking || question.trim().length < 3}
          className="btn-primary min-h-11 rounded-xl px-5 py-2 text-sm font-semibold disabled:opacity-40"
        >
          {asking ? "Checking…" : "Ask"}
        </button>
      </form>

      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {CHIPS.map((chip) => (
          <button
            key={chip}
            type="button"
            onClick={() => onChip(chip)}
            disabled={asking}
            className="tint-neutral rounded-full px-2.5 py-1 text-[10px] font-medium transition hover:opacity-80 disabled:opacity-50"
          >
            {chip}
          </button>
        ))}
      </div>

      {asking && (
        <div className="mt-4 space-y-2" aria-label="Loading portfolio answer">
          <div className="h-3 w-11/12 animate-pulse rounded bg-[var(--bg-subtle)]" />
          <div className="h-3 w-8/12 animate-pulse rounded bg-[var(--bg-subtle)]" />
        </div>
      )}

      {error && !asking && (
        <div
          role="alert"
          className={`mt-4 rounded-xl px-3 py-3 text-sm ${
            errorKind === "db" ? "tint-amber" : "tint-rose"
          }`}
        >
          <p className="font-medium">{errorKind === "db" ? "Brief cache unavailable" : "Answer withheld"}</p>
          <p className="mt-1 break-words text-xs leading-relaxed opacity-90">{error}</p>
        </div>
      )}

      {result && !asking && (
        <div
          className={`mt-4 rounded-xl px-4 py-4 text-sm ${
            result.status === "refused"
              ? "tint-amber"
              : result.status === "insufficient" || result.status === "error"
                ? "surface-subtle text-sub"
                : "surface-subtle text-main"
          }`}
        >
          {result.status === "refused" && (
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide">SEBI guardrail · refused</p>
          )}
          {result.status === "insufficient" && (
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-dim">
              Withheld · no verified basis
            </p>
          )}
          <p className="break-words leading-relaxed">
            <PortfolioAnswerText text={result.answer} onOpen={onOpen} />
          </p>

          {result.citations.length > 0 && (
            <div className="mt-3 space-y-1.5">
              {result.citations.map((c, i) => (
                <details
                  key={`${c.ticker}-${c.pageNumber}-${i}`}
                  className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-2 text-xs"
                >
                  <summary className="flex cursor-pointer items-center justify-between gap-2 text-sub">
                    <span>
                      [{c.ticker} · Page {c.pageNumber}]
                    </span>
                    <span className="text-[10px] text-dim">{c.headline ?? "verified quote"}</span>
                  </summary>
                  <blockquote className="mt-1.5 break-words border-l border-[var(--border-hairline)] pl-2.5 text-[11px] italic leading-relaxed text-sub">
                    “{c.quote}”
                  </blockquote>
                  {c.ticker && (
                    <button
                      onClick={() => onOpen(c.ticker as string)}
                      className="btn-ghost mt-1.5 min-h-8 rounded-lg px-2 py-1 text-[10px]"
                    >
                      Open {c.ticker}
                    </button>
                  )}
                </details>
              ))}
            </div>
          )}

          {result.status === "answered" && (result.explanation || (result.factsUsed && result.factsUsed.length > 0)) && (
            <details className="mt-2 text-[11px] text-sub">
              <summary className="cursor-pointer font-medium text-dim hover:text-sub">How calculated</summary>
              {result.explanation && <p className="mt-1.5 leading-relaxed">{result.explanation}</p>}
              {result.factsUsed && result.factsUsed.length > 0 && (
                <p className="mt-1 text-[10px] text-dim">Inputs: {result.factsUsed.join(", ")}</p>
              )}
              {result.intent && <p className="mt-1 text-[10px] text-dim">Intent: {result.intent}</p>}
            </details>
          )}

          {result.status === "answered" && result.suggestions && result.suggestions.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {result.suggestions.slice(0, 4).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onChip(s)}
                  disabled={asking}
                  className="tint-neutral rounded-full px-2.5 py-1 text-[10px] font-medium transition hover:opacity-80 disabled:opacity-50"
                >
                  {s}
                </button>
              ))}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2 text-[10px] text-dim">
            <span className="rounded-full bg-[var(--bg-surface)] px-2 py-0.5">{result.basis}</span>
            {result.verification && !result.verification.passed && (
              <span
                className="tint-amber rounded-full px-2 py-0.5 font-semibold"
                title={result.verification.unverified_claims.map((c) => `${c.claim} (${c.reason})`).join("; ")}
              >
                Unverified · {result.verification.unverified_claims.length} claim
                {result.verification.unverified_claims.length === 1 ? "" : "s"}
              </span>
            )}
            {meta && (
              <details>
                <summary className="cursor-pointer text-dim hover:text-sub">Details</summary>
                <span className="mt-1 block break-words">{meta}</span>
              </details>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
