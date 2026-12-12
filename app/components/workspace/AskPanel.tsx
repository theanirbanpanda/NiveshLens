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
    <section className="rounded-2xl border border-emerald-400/20 bg-emerald-400/[0.04] p-3.5 sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-300">Ask your portfolio</h2>
        <span className="text-[10px] text-slate-500">Grounded · refused if unsupported</span>
      </div>

      <form onSubmit={onSubmit} className="mt-2 flex flex-col gap-2 sm:flex-row">
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={500}
          placeholder="e.g. What are the biggest shared risks?"
          className="min-h-10 min-w-0 flex-1 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2 text-sm text-slate-200 outline-none transition focus:border-emerald-400/60"
        />
        <button
          type="submit"
          disabled={asking || question.trim().length < 3}
          className="min-h-10 rounded-xl bg-emerald-400 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-300 disabled:opacity-40"
        >
          {asking ? "Checking…" : "Ask"}
        </button>
      </form>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {CHIPS.map((chip) => (
          <button
            key={chip}
            type="button"
            onClick={() => onChip(chip)}
            disabled={asking}
            className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[10px] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300 disabled:opacity-50"
          >
            {chip}
          </button>
        ))}
      </div>

      {asking && (
        <div className="mt-3 space-y-2" aria-label="Loading portfolio answer">
          <div className="h-3 w-11/12 animate-pulse rounded bg-white/5" />
          <div className="h-3 w-8/12 animate-pulse rounded bg-white/5" />
        </div>
      )}

      {error && !asking && (
        <div
          role="alert"
          className={`mt-3 rounded-xl border px-3 py-3 text-sm ${
            errorKind === "db"
              ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
              : "border-rose-400/30 bg-rose-400/10 text-rose-200"
          }`}
        >
          <p className="font-medium">{errorKind === "db" ? "Brief cache unavailable" : "Answer withheld"}</p>
          <p className="mt-1 break-words text-xs leading-relaxed opacity-90">{error}</p>
        </div>
      )}

      {result && !asking && (
        <div
          className={`mt-3 rounded-xl border px-3 py-3 text-sm ${
            result.status === "refused"
              ? "border-amber-400/30 bg-amber-400/10 text-amber-100"
              : result.status === "insufficient" || result.status === "error"
                ? "border-white/10 bg-white/5 text-slate-300"
                : "border-emerald-400/25 bg-emerald-400/[0.07] text-slate-100"
          }`}
        >
          {result.status === "refused" && (
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
              SEBI guardrail · refused
            </p>
          )}
          {result.status === "insufficient" && (
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Withheld · no verified basis
            </p>
          )}
          <p className="break-words leading-relaxed">
            <PortfolioAnswerText text={result.answer} onOpen={onOpen} />
          </p>

          {result.citations.length > 0 && (
            <div className="mt-2 space-y-1.5">
              {result.citations.map((c, i) => (
                <details
                  key={`${c.ticker}-${c.pageNumber}-${i}`}
                  className="rounded-lg border border-white/10 bg-[#0B0F14] px-2.5 py-2 text-xs"
                >
                  <summary className="flex cursor-pointer items-center justify-between gap-2 text-slate-300">
                    <span className="text-emerald-400">
                      [{c.ticker} · Page {c.pageNumber}]
                    </span>
                    <span className="text-[10px] text-slate-500">{c.headline ?? "verified quote"}</span>
                  </summary>
                  <blockquote className="mt-1.5 break-words border-l-2 border-emerald-400/40 pl-2.5 text-[11px] italic leading-relaxed text-slate-400">
                    “{c.quote}”
                  </blockquote>
                  {c.ticker && (
                    <button
                      onClick={() => onOpen(c.ticker as string)}
                      className="mt-1.5 min-h-8 rounded-lg border border-white/10 px-2 py-1 text-[10px] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300"
                    >
                      Open {c.ticker}
                    </button>
                  )}
                </details>
              ))}
            </div>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
            <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5">{result.basis}</span>
            {result.verification && !result.verification.passed && (
              <span
                className="rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 font-semibold text-amber-200"
                title={result.verification.unverified_claims.map((c) => `${c.claim} (${c.reason})`).join("; ")}
              >
                Unverified · {result.verification.unverified_claims.length} claim
                {result.verification.unverified_claims.length === 1 ? "" : "s"}
              </span>
            )}
            {meta && (
              <details>
                <summary className="cursor-pointer text-slate-500 hover:text-slate-300">Details</summary>
                <span className="mt-1 block break-words">{meta}</span>
              </details>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
