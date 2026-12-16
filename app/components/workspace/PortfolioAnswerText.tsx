"use client";

/** Renders `[TICKER · Page 12]` and `[Portfolio · deterministic]` markers as pills; the portfolio pill reads "computed". */
export function PortfolioAnswerText({ text, onOpen }: { text: string; onOpen: (ticker: string) => void }) {
  const parts = text.split(/(\[[A-Z0-9&-]+\s*[·•]\s*Page\s*\d+\]|\[Portfolio\s*[·•]\s*deterministic\])/gi);
  return (
    <>
      {parts.map((part, i) => {
        const co = part.match(/^\[([A-Z0-9&-]+)\s*[·•]\s*Page\s*(\d+)\]$/i);
        if (co) {
          return (
            <button
              key={i}
              type="button"
              onClick={() => onOpen(co[1].toUpperCase())}
              className="mx-0.5 inline-flex items-center rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 align-baseline text-[11px] font-medium text-main transition hover:bg-[var(--bg-active)]"
            >
              {co[1]} · Page {co[2]}
            </button>
          );
        }
        if (/^\[Portfolio\s*[·•]\s*deterministic\]$/i.test(part)) {
          return (
            <span
              key={i}
              className="mx-0.5 inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 align-baseline text-[11px] text-sub"
            >
              Portfolio · computed
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}
