"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  AgentRun,
  Announcement,
  ApiError,
  AskResult,
  Fundamentals,
  StockBrief,
  VerifiedBullet,
} from "@/lib/uiTypes";
import { MiniStat, money } from "./ui";
import { dateLabel, isDatabaseFailure } from "./format";

/**
 * Per-stock drawer: fundamentals, tone, quote-verified bullets, filings and a
 * transcript-scoped ask box. Provider/latency/corpus metadata is folded into a
 * Details toggle so the primary surface stays on what happened and what it is
 * sourced from.
 */
export function DeepDive({ ticker, onClose }: { ticker: string; onClose: () => void }) {
  const [brief, setBrief] = useState<StockBrief | null>(null);
  const [fallback, setFallback] = useState<{
    fundamentals?: Fundamentals | null;
    announcements?: Announcement[];
    message?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<"db" | "generic">("generic");
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const [question, setQuestion] = useState("");
  const [ask, setAsk] = useState<AskResult | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askErrorKind, setAskErrorKind] = useState<"db" | "generic">("generic");
  const [activePage, setActivePage] = useState<number | null>(null);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setFallback(null);
    setBrief(null);
    (async () => {
      try {
        const res = await fetch("/api/stock-brief", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ticker }),
        });
        const json = (await res.json()) as StockBrief & ApiError & {
          fundamentals?: Fundamentals | null;
          announcements?: Announcement[];
          warnings?: string[];
        };
        if (cancelled) return;
        if (!res.ok) {
          if (json.fundamentals || json.announcements) {
            setFallback({
              fundamentals: json.fundamentals,
              announcements: json.announcements,
              message: json.message ?? json.error ?? "No verified brief is available for this filing.",
            });
            return;
          }
          setErrorKind(isDatabaseFailure(res, json) ? "db" : "generic");
          throw new Error(
            json.message ??
              (isDatabaseFailure(res, json)
                ? "The transcript database is unavailable. Retry in a moment."
                : json.error ?? "Brief unavailable."),
          );
        }
        setBrief(json);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Brief unavailable.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ticker, reloadKey]);

  async function submitAsk(e?: React.FormEvent) {
    e?.preventDefault();
    if (!question.trim() || asking) return;
    setAsking(true);
    setAskError(null);
    setAsk(null);
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticker, question: question.trim() }),
      });
      const json = (await res.json()) as AskResult & ApiError;
      if (!res.ok && json.status !== "refused" && json.status !== "not_indexed") {
        setAskErrorKind(isDatabaseFailure(res, json) ? "db" : "generic");
        throw new Error(
          json.message ??
            (isDatabaseFailure(res, json)
              ? "The transcript database is unavailable. Retry in a moment."
              : json.error ?? "The question could not be answered."),
        );
      }
      setAsk(json);
      setActivePage(null);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "The question could not be answered.");
    } finally {
      setAsking(false);
    }
  }

  const detailMeta = brief
    ? [
        brief.provider ?? brief.growth.provider ?? brief.risk.provider,
        `${brief.latencyMs} ms`,
        `${brief.document.pages} pages · ${brief.document.chunkCount} chunks`,
        brief.growth.latencyMs || brief.risk.latencyMs
          ? `agents ${brief.growth.latencyMs} ms / ${brief.risk.latencyMs} ms`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`${ticker} deep dive`}
    >
      <button
        aria-label="Close deep dive"
        onClick={onClose}
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
      />
      <div className="relative flex h-full w-full min-w-0 flex-col overflow-y-auto border-l border-white/10 bg-[#0B0F14] shadow-2xl sm:max-w-2xl">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-white/10 bg-[#0B0F14]/95 px-4 py-3 backdrop-blur sm:px-5">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-100">
              {brief ? brief.document.company : ticker}
              {brief && <span className="ml-2 font-normal text-slate-500">{brief.document.quarter}</span>}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">Deep dive · fundamentals, tone, quotes and filings</p>
          </div>
          <button
            onClick={onClose}
            className="min-h-9 shrink-0 rounded-lg px-2 text-xs text-slate-400 transition hover:text-slate-100"
          >
            Close
          </button>
        </div>

        <div className="min-w-0 px-4 py-4 sm:px-5">
          {loading && <BriefSkeleton />}

          {error && (
            <div
              role="alert"
              className={`rounded-xl border px-3 py-3 text-sm ${
                errorKind === "db"
                  ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                  : "border-rose-400/30 bg-rose-400/10 text-rose-200"
              }`}
            >
              <p className="font-medium">{errorKind === "db" ? "Database unavailable" : "Brief unavailable"}</p>
              <p className="mt-1 break-words text-xs leading-relaxed opacity-90">{error}</p>
              <button
                onClick={() => setReloadKey((k) => k + 1)}
                className="mt-3 min-h-9 rounded-lg border border-current/30 bg-white/5 px-3 py-1.5 text-xs font-semibold transition hover:bg-white/10"
              >
                Retry
              </button>
            </div>
          )}

          {fallback && !loading && (
            <div className="space-y-4">
              <div className="rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-3 py-3">
                <p className="text-xs font-semibold text-amber-300">No quote-verified brief</p>
                <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-400">{fallback.message}</p>
              </div>
              {fallback.fundamentals && <FundamentalsBlock fundamentals={fallback.fundamentals} />}
              {fallback.announcements && fallback.announcements.length > 0 && (
                <FilingsTimeline announcements={fallback.announcements} />
              )}
            </div>
          )}

          {brief && (
            <div className="space-y-4">
              {brief.document.sourceUrl && (
                <a
                  href={brief.document.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block break-words text-[11px] text-emerald-400 underline-offset-2 hover:underline"
                >
                  Source: {brief.document.title} · {brief.document.pages} pages
                </a>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    brief.tone.label === "Constructive"
                      ? "bg-emerald-400/10 text-emerald-300"
                      : brief.tone.label === "Cautious"
                        ? "bg-rose-400/10 text-rose-300"
                        : "bg-white/5 text-slate-300"
                  }`}
                >
                  {brief.tone.label}
                </span>
                <span className="min-w-0 break-words text-[11px] leading-relaxed text-slate-400">
                  {brief.tone.summary}
                </span>
              </div>

              {brief.fundamentals && <FundamentalsBlock fundamentals={brief.fundamentals} />}

              <GuidanceBlock growth={brief.growth} risk={brief.risk} />

              <div className="grid gap-3 lg:grid-cols-2">
                <CategorisedColumn
                  title="Good news"
                  tone="good"
                  run={brief.growth}
                  empty="No concrete positive development passed verification."
                />
                <CategorisedColumn
                  title="Red flags"
                  tone="bad"
                  run={brief.risk}
                  empty="No concrete pressure or risk passed verification."
                />
              </div>

              <p className="text-[11px] leading-relaxed text-slate-500">
                <span className="money">{brief.totals.verified}</span> quote
                {brief.totals.verified === 1 ? "" : "s"} verified character-for-character ·{" "}
                <span className="money">{brief.totals.dropped}</span> rejected by the verifier ·{" "}
                {brief.totals.replaced > 0 && (
                  <>
                    <span className="money">{brief.totals.replaced}</span> draft
                    {brief.totals.replaced === 1 ? "" : "s"} replaced on strict retry ·{" "}
                  </>
                )}
                <span className="money">{brief.totals.pageMismatches}</span> page mismatch
                {brief.totals.pageMismatches === 1 ? "" : "es"} corrected. No quote, no bullet.
              </p>

              {detailMeta && (
                <details className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-[10px] text-slate-500">
                  <summary className="cursor-pointer select-none hover:text-slate-300">
                    Details · provider, latency, corpus
                  </summary>
                  <p className="money mt-1 break-words">{detailMeta}</p>
                </details>
              )}

              {brief.announcements && brief.announcements.length > 0 && (
                <FilingsTimeline announcements={brief.announcements} />
              )}

              <div className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
                <p className="text-xs font-semibold text-slate-200">Ask this transcript</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                  Factual questions only. Every answer must carry a verbatim quote; otherwise it is withheld.
                </p>
                <form onSubmit={submitAsk} className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <input
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    maxLength={500}
                    placeholder="e.g. What did management say about demand?"
                    className="min-h-11 min-w-0 flex-1 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2 text-sm text-slate-200 outline-none transition focus:border-emerald-400/60"
                  />
                  <button
                    type="submit"
                    disabled={asking || question.trim().length < 3}
                    className="min-h-11 rounded-xl bg-emerald-400 px-5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-300 disabled:opacity-40"
                  >
                    {asking ? "Checking…" : "Ask"}
                  </button>
                </form>

                {askError && !asking && (
                  <div
                    role="alert"
                    className={`mt-3 rounded-xl border px-3 py-3 text-sm ${
                      askErrorKind === "db"
                        ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                        : "border-rose-400/30 bg-rose-400/10 text-rose-200"
                    }`}
                  >
                    <p className="font-medium">
                      {askErrorKind === "db" ? "Database unavailable" : "Answer withheld"}
                    </p>
                    <p className="mt-1 break-words text-xs leading-relaxed opacity-90">{askError}</p>
                  </div>
                )}

                {ask && !asking && (
                  <div
                    className={`mt-3 rounded-xl border px-3 py-3 text-sm ${
                      ask.status === "refused"
                        ? "border-amber-400/30 bg-amber-400/10 text-amber-100"
                        : ask.status === "insufficient" ||
                            ask.status === "not_indexed" ||
                            ask.status === "error" ||
                            ask.status === "degraded"
                          ? "border-white/10 bg-white/5 text-slate-300"
                          : "border-emerald-400/25 bg-emerald-400/[0.07] text-slate-100"
                    }`}
                  >
                    {ask.status === "refused" && (
                      <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                        SEBI guardrail · refused
                      </p>
                    )}
                    {ask.status === "insufficient" && (
                      <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        Withheld · no verified quote
                      </p>
                    )}
                    {ask.status === "degraded" && (
                      <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                        Model chain unavailable · no answer invented
                      </p>
                    )}
                    <p className="break-words leading-relaxed">
                      <AnswerWithPagePills text={ask.answer} onPage={setActivePage} />
                    </p>

                    {ask.verification && !ask.verification.passed && (
                      <div className="mt-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-200">
                        <p className="font-semibold">Unverified — check source filing</p>
                        <p className="mt-0.5 text-amber-200/80">
                          {ask.verification.unverified_claims
                            .slice(0, 3)
                            .map((c) => `${c.claim} (${c.reason.replaceAll("_", " ")})`)
                            .join(" · ")}
                          {ask.verification.unverified_claims.length > 3
                            ? ` · +${ask.verification.unverified_claims.length - 3} more`
                            : ""}
                        </p>
                      </div>
                    )}

                    {ask.citations.length > 0 && (
                      <div className="mt-2 space-y-1.5">
                        {ask.citations.map((c, i) => (
                          <details
                            key={`${c.pageNumber}-${i}-${activePage === c.pageNumber ? "open" : "closed"}`}
                            open={activePage === c.pageNumber}
                            className="rounded-lg border border-white/10 bg-[#0B0F14] px-3 py-2 text-xs"
                          >
                            <summary className="flex cursor-pointer items-center justify-between gap-2 text-slate-300">
                              <span className="text-emerald-400">[Page {c.pageNumber}] quote</span>
                              <span className="text-[10px] text-slate-500">
                                {c.pageMatched ? "page verified" : `corrected from page ${c.claimedPageNumber}`}
                              </span>
                            </summary>
                            <blockquote className="mt-2 break-words border-l-2 border-emerald-400/40 pl-3 text-[11px] italic leading-relaxed text-slate-400">
                              “{c.quote}”
                            </blockquote>
                          </details>
                        ))}
                      </div>
                    )}

                    {(ask.provider || ask.latencyMs !== undefined) && (
                      <details className="mt-2 text-[10px] text-slate-500">
                        <summary className="cursor-pointer select-none hover:text-slate-300">Details</summary>
                        <p className="money mt-1 break-words">
                          {[ask.provider, ask.latencyMs !== undefined ? `${ask.latencyMs} ms` : null]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </details>
                    )}
                  </div>
                )}
              </div>

              <Feedback ticker={ticker} quarter={brief.document.quarter} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------ drawer sections */

function FundamentalsBlock({ fundamentals }: { fundamentals: Fundamentals }) {
  return (
    <section className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-semibold text-slate-200">Fundamentals</p>
        <span className="text-[10px] text-slate-500">
          Screener.in · latest reported {fundamentals.asOf}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MiniStat label="P/E" value={fundamentals.pe !== null ? `${fundamentals.pe.toFixed(1)}x` : "—"} />
        <MiniStat label="ROE" value={fundamentals.roe !== null ? `${fundamentals.roe.toFixed(1)}%` : "—"} />
        <MiniStat
          label="Debt / equity"
          value={fundamentals.debtToEquity !== null ? fundamentals.debtToEquity.toFixed(2) : "—"}
        />
        <MiniStat
          label="Market cap"
          value={fundamentals.marketCapCr !== null ? `₹${fundamentals.marketCapCr.toLocaleString("en-IN")} Cr` : "—"}
        />
      </div>

      {fundamentals.quarters.length > 0 && (
        <div className="mt-4">
          <p className="text-[11px] font-medium text-slate-400">Last four quarters</p>
          <div className="mt-2 space-y-1">
            {fundamentals.quarters.map((q) => (
              <div
                key={q.label}
                className="grid grid-cols-[1fr_1fr_1fr] items-baseline gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-[11px]"
              >
                <span className="truncate text-slate-400">{q.label}</span>
                <span className="money text-right text-slate-300">
                  {q.salesCr !== null ? `₹${q.salesCr.toLocaleString("en-IN")} Cr` : "—"}
                </span>
                <span className="money text-right text-slate-400">
                  {q.opmPct !== null ? `OPM ${q.opmPct}%` : "OPM —"}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-1 text-[10px] text-slate-500">Sales in ₹ crore; OPM is the reported operating margin.</p>
        </div>
      )}

      {fundamentals.promoter && (
        <div className="mt-4 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] font-medium text-slate-300">Promoter holding</p>
            <span className="money text-[11px] text-slate-200">
              {fundamentals.promoter.latestPct.toFixed(2)}%
              {fundamentals.promoter.changeBps !== null && fundamentals.promoter.changeBps !== 0 ? (
                <span className={fundamentals.promoter.changeBps > 0 ? "text-emerald-400" : "text-rose-400"}>
                  {" "}
                  ({fundamentals.promoter.changeBps > 0 ? "+" : ""}
                  {fundamentals.promoter.changeBps} bps / 4Q)
                </span>
              ) : null}
            </span>
          </div>
          <p className="mt-1 break-words text-[10px] text-slate-500">
            {fundamentals.promoter.fourQ.map((p) => `${p.label} ${p.pct.toFixed(2)}%`).join(" · ")} ·{" "}
            {fundamentals.promoter.pledgePct === null
              ? "no pledge row reported"
              : fundamentals.promoter.pledgePct > 0
                ? `${fundamentals.promoter.pledgePct.toFixed(2)}% pledged`
                : "zero pledged"}
          </p>
        </div>
      )}
    </section>
  );
}

function GuidanceBlock({ growth, risk }: { growth: AgentRun; risk: AgentRun }) {
  const g = growth.guidance ?? risk.guidance;
  return (
    <section className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
      <p className="text-xs font-semibold text-slate-200">Management guidance</p>
      {g ? (
        <>
          <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-300">{g.text}</p>
          <details className="mt-2 text-[11px]">
            <summary className="cursor-pointer text-emerald-400">[Page {g.pageNumber}] verified quote</summary>
            <blockquote className="mt-1 break-words border-l-2 border-emerald-400/30 pl-2 italic leading-relaxed text-slate-500">
              “{g.quote}”
            </blockquote>
          </details>
        </>
      ) : (
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          No explicit forward-looking outlook passed verbatim verification this quarter. Historical results are not
          relabelled as guidance.
        </p>
      )}
    </section>
  );
}

function CategorisedColumn({
  title,
  tone: columnTone,
  run,
  empty,
}: {
  title: string;
  tone: "good" | "bad";
  run: AgentRun;
  empty: string;
}) {
  const dot = columnTone === "good" ? "bg-emerald-400" : "bg-rose-400";
  const titleCls = columnTone === "good" ? "text-emerald-400" : "text-rose-400";
  const groups = useMemo(() => {
    const map = new Map<string, VerifiedBullet[]>();
    for (const b of run.bullets) {
      const key = b.category || "Other";
      const list = map.get(key) ?? [];
      list.push(b);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [run.bullets]);

  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-[#0F1520] p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className={`flex items-center gap-2 text-xs font-semibold ${titleCls}`}>
          <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} /> {title}
        </p>
        <span className="money shrink-0 text-[10px] text-slate-500">{run.bullets.length} passed</span>
      </div>
      {run.bullets.length === 0 ? (
        <p className="text-xs leading-relaxed text-slate-500">
          {run.error === "no_chunks_retrieved" ? "No source passage retrieved." : empty}
        </p>
      ) : (
        <div className="space-y-3">
          {groups.map(([category, bullets]) => (
            <div key={category} className="min-w-0">
              <p className="mb-1.5 inline-flex rounded bg-white/5 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-400">
                {category}
              </p>
              <ul className="space-y-2">
                {bullets.map((b, i) => (
                  <li key={`${b.pageNumber}-${i}`} className="min-w-0 rounded-lg bg-white/[0.03] px-3 py-2">
                    <p className="text-xs font-semibold text-slate-200">{b.heading}</p>
                    <p className="mt-0.5 break-words text-[11px] leading-relaxed text-slate-400">{b.claim}</p>
                    <details className="mt-1 text-[11px]">
                      <summary className="cursor-pointer select-none text-emerald-400">
                        [Page {b.pageNumber}] quote
                        {!b.pageMatched && <span className="ml-1 text-amber-300">(page corrected)</span>}
                      </summary>
                      <blockquote className="mt-1 break-words border-l-2 border-white/10 pl-2 text-[11px] italic leading-relaxed text-slate-500">
                        “{b.quote}”
                      </blockquote>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {run.dropped.length > 0 && (
        <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
          {run.dropped.length} proposed bullet{run.dropped.length === 1 ? "" : "s"} dropped: quote not found
          verbatim in the source.
        </p>
      )}
    </div>
  );
}

function FilingsTimeline({ announcements }: { announcements: Announcement[] }) {
  return (
    <section className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
      <p className="text-xs font-semibold text-slate-200">Recent material filings</p>
      <ul className="mt-2 space-y-2">
        {announcements.slice(0, 3).map((a, i) => (
          <li key={`${a.headline}-${i}`} className="min-w-0 rounded-lg bg-white/[0.03] px-3 py-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-[10px] uppercase tracking-wide text-slate-500">{dateLabel(a.date)}</span>
              {a.pdfUrl && (
                <a
                  href={a.pdfUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[10px] font-medium text-emerald-400 hover:underline"
                >
                  PDF
                </a>
              )}
            </div>
            <p className="mt-0.5 break-words text-[11px] leading-relaxed text-slate-300">{a.headline}</p>
            {a.summary && (
              <p className="mt-0.5 break-words text-[10px] leading-relaxed text-slate-500">{a.summary}</p>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[10px] text-slate-500">
        Routine filings (newspaper publication, ESOP allotments, compliance certificates) are filtered out.
      </p>
    </section>
  );
}

function Feedback({ ticker, quarter }: { ticker: string; quarter: string }) {
  const [helpful, setHelpful] = useState<boolean | null>(null);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(value: boolean) {
    setHelpful(value);
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticker, quarter, helpful: value, note: note.trim() || undefined }),
      });
      if (!res.ok) throw new Error("Feedback could not be stored.");
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Feedback could not be stored.");
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
      <p className="text-xs font-semibold text-slate-200">Was this brief useful?</p>
      {sent ? (
        <p className="mt-1 text-[11px] text-emerald-400">Thanks — feedback stored.</p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              onClick={() => void send(true)}
              disabled={sending}
              className="min-h-9 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-1.5 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-400/20 disabled:opacity-50"
            >
              Helpful
            </button>
            <button
              onClick={() => void send(false)}
              disabled={sending}
              className="min-h-9 rounded-lg border border-rose-400/30 bg-rose-400/10 px-3 py-1.5 text-[11px] font-medium text-rose-300 transition hover:bg-rose-400/20 disabled:opacity-50"
            >
              Not helpful
            </button>
          </div>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder="Optional note"
            className="mt-2 w-full min-w-0 rounded-lg border border-white/10 bg-[#0B0F14] px-2.5 py-2 text-[11px] text-slate-200 outline-none focus:border-emerald-400/60"
          />
          {helpful !== null && !sending && error && <p className="mt-1 text-[10px] text-rose-300">{error}</p>}
        </>
      )}
    </section>
  );
}

function AnswerWithPagePills({ text, onPage }: { text: string; onPage: (page: number) => void }) {
  const parts = text.split(/(\[Page\s+\d+\])/gi);
  return (
    <>
      {parts.map((part, i) => {
        const match = part.match(/^\[Page\s+(\d+)\]$/i);
        if (!match) return <span key={i}>{part}</span>;
        const page = Number(match[1]);
        return (
          <button
            key={i}
            type="button"
            onClick={() => onPage(page)}
            className="mx-0.5 inline-flex items-center rounded-md border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 align-baseline text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-400/20"
          >
            [Page {page}]
          </button>
        );
      })}
    </>
  );
}

function BriefSkeleton() {
  return (
    <div className="space-y-3" aria-label="Loading brief">
      <div className="h-20 animate-pulse rounded-xl bg-white/5" />
      <div className="h-28 animate-pulse rounded-xl bg-white/5" />
      <div className="grid gap-3 lg:grid-cols-2">
        {[0, 1].map((col) => (
          <div key={col} className="h-40 animate-pulse rounded-xl bg-white/5" />
        ))}
      </div>
    </div>
  );
}
