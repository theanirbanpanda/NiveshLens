"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { WorkspaceTab } from "@/lib/uiTypes";
import { ConnectAiPanel } from "./ConnectAiPanel";
import { usePortfolioPresence } from "./PortfolioPresence";
import { SaveReportButton } from "../save-report-button";
import { ThemeToggle } from "./ThemeToggle";
import { UploadFirstPrompt, type UploadFirstKind } from "./UploadFirstPrompt";
import { useWorkspaceState } from "./WorkspaceState";

const NAV: Array<{ id: WorkspaceTab; label: string; path: string }> = [
  {
    id: "overview",
    label: "Overview",
    path: "M3 10.5L12 3l9 7.5M5 9.5V20a1 1 0 001 1h4.5v-5.5h3V21H18a1 1 0 001-1V9.5",
  },
  {
    id: "risks",
    label: "Hidden Risks",
    path: "M12 3l7.5 4.2v5.3c0 4.5-3.2 7.8-7.5 8.5-4.3-.7-7.5-4-7.5-8.5V7.2L12 3z",
  },
  {
    id: "ipo",
    label: "Management",
    path: "M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z",
  },
  {
    id: "tax",
    label: "Tax Savings",
    path: "M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2z",
  },
  {
    id: "ask",
    label: "Ask AI",
    path: "M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z",
  },
];

function BrandMark() {
  return (
    <svg className="h-7 w-7 shrink-0" viewBox="0 0 32 32" fill="none" aria-hidden>
      <rect width="32" height="32" rx="9" fill="var(--accent-strong)" />
      <path
        d="M9.5 21.5V10.5L17.5 21.5V10.5"
        stroke="#FFFFFF"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="22.5" cy="11.5" r="2.2" fill="#FFE2D4" />
    </svg>
  );
}

function BrandLink({ onHome }: { onHome: (event: React.MouseEvent<HTMLAnchorElement>) => void }) {
  return (
    <Link
      href="/"
      onClick={onHome}
      aria-label="NiveshLens — go to landing page"
      className="flex min-w-0 items-center gap-2 text-left sm:gap-2.5"
    >
      <BrandMark />
      <span className="text-[15px] font-semibold tracking-tight text-main">NiveshLens</span>
    </Link>
  );
}

/**
 * Calm fintech shell: a 220 px sidebar holding exactly the five investor
 * views, a sticky header with the active portfolio identity and quiet utility
 * actions, and the content column. The sidebar only exists while a portfolio
 * is loaded; the empty landing page and a fresh /evals visit run full-width
 * with the brand mark in the header. The theme toggle and the mobile drawer
 * are the only interactive chrome here; all portfolio state stays in the page.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { data, setData, tab, setTab, setNewlyIndexed, setScan } = useWorkspaceState();
  const { hasPortfolio } = usePortfolioPresence();
  const [menuOpen, setMenuOpen] = useState(false);
  const [uploadPrompt, setUploadPrompt] = useState<UploadFirstKind | null>(null);

  const onEvals = pathname?.startsWith("/evals") ?? false;
  const showSidebar = Boolean(data);

  useEffect(() => {
    setMenuOpen(false);
    setUploadPrompt(null);
  }, [pathname, showSidebar]);

  useEffect(() => {
    if (hasPortfolio) setUploadPrompt(null);
  }, [hasPortfolio]);

  useEffect(() => {
    if (!menuOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [menuOpen]);

  function openUpload() {
    window.dispatchEvent(new Event("nivesh:upload"));
  }

  const closeUploadPrompt = useCallback(() => setUploadPrompt(null), []);
  const uploadFromPrompt = useCallback(() => {
    setUploadPrompt(null);
    window.dispatchEvent(new Event("nivesh:upload"));
  }, []);
  const sampleFromPrompt = useCallback(() => {
    setUploadPrompt(null);
    window.dispatchEvent(new Event("nivesh:sample"));
  }, []);

  // The brand mark always returns to the empty landing page, from any route
  // and even when a workspace portfolio is still in memory. The page listener
  // clears its local drawer/flag state; the shared workspace resets here so
  // it also works when /evals is mounted without the page.
  function goHome(event: React.MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    window.dispatchEvent(new Event("nivesh:go-home"));
    setData(null);
    setTab("overview");
    setNewlyIndexed(new Set());
    setScan({});
    setMenuOpen(false);
    if (pathname !== "/") router.push("/");
  }

  function goTo(next: WorkspaceTab) {
    setTab(next);
    setMenuOpen(false);
    if (pathname !== "/") router.push("/");
  }

  const identity = data
    ? data.meta.source === "sample"
      ? "Sample Portfolio"
      : data.meta.clientId
        ? `Kite · ${data.meta.clientId}`
        : data.meta.fileName ?? "Uploaded Portfolio"
    : onEvals
      ? "Workspace"
      : "Upload a portfolio";

  // The header pill shares a 390px row with four actions, so phones get the
  // short form instead of a label clipped mid-word.
  const shortIdentity = data
    ? data.meta.source === "sample"
      ? "Sample"
      : data.meta.clientId
        ? "Kite"
        : (data.meta.fileName ?? "Portfolio").replace(/\.[^.]+$/, "")
    : onEvals
      ? "Workspace"
      : "Upload";

  return (
    <div className="min-h-screen">
      {/* Mobile backdrop */}
      {showSidebar && menuOpen && (
        <button
          aria-label="Close navigation"
          onClick={() => setMenuOpen(false)}
          className="fade-in fixed inset-0 z-40 bg-[var(--overlay)] backdrop-blur-[2px] lg:hidden"
        />
      )}

      {/* Sidebar: only exists once a portfolio (sample or upload) is loaded */}
      {showSidebar && (
        <aside
          className={`app-sidebar no-print fixed inset-y-0 left-0 z-50 flex w-[220px] flex-col justify-between transition-transform duration-200 lg:translate-x-0 ${
            menuOpen ? "translate-x-0" : "-translate-x-full"
          }`}
          aria-label="Primary navigation"
        >
          <div className="flex flex-col gap-7 p-4">
            <div className="flex items-center justify-between px-2 pt-1">
              <BrandLink onHome={goHome} />
              <button
                onClick={() => setMenuOpen(false)}
                className="icon-btn lg:hidden"
                aria-label="Close navigation"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <nav className="flex flex-col gap-1" aria-label="Workspace sections">
              {NAV.map((item) => {
                const active = !onEvals && tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => goTo(item.id)}
                    aria-current={active ? "page" : undefined}
                    className={`nav-btn flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] ${
                      active ? "active" : ""
                    }`}
                  >
                    <svg
                      className="h-[18px] w-[18px] shrink-0 opacity-80"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      viewBox="0 0 24 24"
                      aria-hidden
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d={item.path} />
                    </svg>
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </aside>
      )}

      {/* Main column */}
      <div className={`flex min-h-screen flex-col ${showSidebar ? "lg:pl-[220px]" : ""}`}>
        <header className="app-header no-print sticky top-0 z-30 flex h-16 items-center justify-between gap-2 px-4 sm:gap-3 sm:px-8">
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            {showSidebar ? (
              <>
                <button
                  onClick={() => setMenuOpen(true)}
                  className="icon-btn -ml-1.5 lg:hidden"
                  aria-label="Open navigation"
                >
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (onEvals) router.push("/");
                    else openUpload();
                  }}
                  className="group flex min-w-0 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs shadow-[var(--shadow-card)] transition hover:border-[var(--border-focus)] max-[359px]:gap-1 max-[359px]:px-2 max-[359px]:text-[11px] sm:gap-2 sm:px-3"
                  title={onEvals ? "Back to the active workspace" : "Active portfolio — upload or switch file"}
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      data ? "bg-[var(--accent-text)]" : "bg-[var(--border-focus)]"
                    }`}
                    aria-hidden
                  />
                  <span className="truncate font-medium text-main">
                    <span className="sm:hidden">{shortIdentity}</span>
                    <span className="hidden sm:inline">{identity}</span>
                  </span>
                  <svg
                    className="hidden h-3 w-3 shrink-0 text-dim transition group-hover:text-main min-[380px]:block"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    viewBox="0 0 24 24"
                    aria-hidden
                  >
                    {onEvals ? (
                      <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
                    ) : (
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
                    )}
                  </svg>
                </button>
              </>
            ) : (
              <BrandLink onHome={goHome} />
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
            {onEvals ? (
              <Link href="/" className="header-action">
                <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
                </svg>
                <span className="hidden sm:inline">Back to Workspace</span>
                <span className="sm:hidden">Back</span>
              </Link>
            ) : (
              <>
                <Link
                  href="/evals"
                  onClick={(event) => {
                    if (!hasPortfolio) {
                      event.preventDefault();
                      setUploadPrompt("evals");
                    }
                  }}
                  className="header-action inline-flex"
                  aria-label={
                    hasPortfolio
                      ? "Eval and Trust Proof"
                      : "Eval and Trust Proof — load a portfolio first"
                  }
                  aria-haspopup={hasPortfolio ? undefined : "dialog"}
                  title={
                    hasPortfolio
                      ? "Eval and Trust Proof"
                      : "Eval and Trust Proof — load a portfolio first"
                  }
                >
                  <span className="hidden sm:inline">Eval &amp; Trust</span>
                  <span className="sm:hidden">Eval</span>
                </Link>
                <span className="hidden md:inline-flex">
                  <ConnectAiPanel
                    label="MCP"
                    locked={!hasPortfolio}
                    onLockedClick={() => setUploadPrompt("mcp")}
                  />
                </span>
                <button
                  type="button"
                  onClick={openUpload}
                  className="btn-primary inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium sm:px-3.5"
                >
                  <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                  </svg>
                  <span className="hidden sm:inline">Upload File</span>
                  <span className="sm:hidden">Upload</span>
                </button>
                {hasPortfolio && (
                  <span className="hidden sm:block">
                    <SaveReportButton />
                  </span>
                )}
              </>
            )}
            <ThemeToggle />
          </div>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-8">{children}</main>

        <footer className="no-print border-t border-[var(--border-hairline)] px-4 py-8 sm:px-8">
          <div className="mx-auto max-w-5xl space-y-2 text-[11px] leading-relaxed text-dim">
            <p>
              NiveshLens is a research and education tool. It is not a SEBI-registered investment adviser and
              does not provide buy, sell or hold recommendations, target prices or return projections.
            </p>
            {(!onEvals || hasPortfolio) && (
              <div className="pt-2 sm:hidden">
                <ConnectAiPanel
                  label="MCP Server"
                  locked={!hasPortfolio}
                  onLockedClick={() => setUploadPrompt("mcp")}
                />
              </div>
            )}
          </div>
        </footer>
      </div>

      {uploadPrompt && (
        <UploadFirstPrompt
          kind={uploadPrompt}
          onClose={closeUploadPrompt}
          onUpload={uploadFromPrompt}
          onSample={sampleFromPrompt}
        />
      )}
    </div>
  );
}
