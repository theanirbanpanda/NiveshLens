"use client";

export function SaveReportButton() {
  return (
    <button
      type="button"
      onClick={() => {
        // Close any open drawer first, then let React commit that state before
        // the browser snapshots the page for print.
        window.dispatchEvent(new Event("nivesh:save-report"));
        window.setTimeout(() => window.print(), 120);
      }}
      className="whitespace-nowrap rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 transition hover:border-emerald-400/60 hover:bg-emerald-400/15 sm:px-3 sm:text-xs"
    >
      <span className="sm:hidden">Save PDF</span>
      <span className="hidden sm:inline">Save Report PDF</span>
    </button>
  );
}
