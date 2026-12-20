"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Eyebrow } from "./workspace/editorial";

export type UploadFirstKind = "evals" | "mcp";

const COPY: Record<
  UploadFirstKind,
  {
    eyebrow: string;
    title: string;
    italic: string;
    body: string;
    steps: [string, string];
  }
> = {
  evals: {
    eyebrow: "Eval & Trust · workspace first",
    title: "Load a portfolio",
    italic: "before the proof.",
    body: "Eval & Trust audits the live engines against your holdings. Upload a holdings file or try the sample portfolio, then open the report from your workspace.",
    steps: ["Load a portfolio", "Open the live eval report"],
  },
  mcp: {
    eyebrow: "MCP server · workspace first",
    title: "Load a portfolio",
    italic: "before you connect.",
    body: "The MCP endpoint exposes read-only tools over the portfolio in your workspace. Upload a holdings file or try the sample portfolio to unlock the server URL, client snippets and handshake test.",
    steps: ["Load a portfolio", "Copy URL & connect an AI app"],
  },
};

/**
 * Landing-page gate for Eval & Trust and MCP.
 *
 * Both destinations read the active workspace, so with no portfolio loaded a
 * click explains what unlocks next instead of opening an empty report or the
 * full connection panel. Upload and sample actions reuse the page events that
 * already own parsing, keeping one source of truth for portfolio state.
 */
export function UploadFirstPrompt({
  kind,
  onClose,
  onUpload,
  onSample,
}: {
  kind: UploadFirstKind;
  onClose: () => void;
  onUpload: () => void;
  onSample: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  const uploadRef = useRef<HTMLButtonElement>(null);
  const copy = COPY[kind];

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    uploadRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus?.();
    };
  }, [mounted, onClose]);

  if (!mounted) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-[var(--overlay)] p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="upload-first-title"
        aria-describedby="upload-first-body"
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[var(--shadow-float)] sm:rounded-3xl"
      >
        <div className="h-1 w-full bg-[var(--accent-strong)]" aria-hidden />
        <div className="px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-5 sm:px-6 sm:pb-6 sm:pt-6">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <Eyebrow>{copy.eyebrow}</Eyebrow>
              <h2
                id="upload-first-title"
                className="editorial-serif mt-3 text-[2rem] leading-[0.98] text-main sm:text-[2.35rem]"
              >
                {copy.title}{" "}
                <span className="editorial-accent block italic sm:inline">{copy.italic}</span>
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close prompt"
              className="icon-btn -mr-1 -mt-1 shrink-0"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          <p id="upload-first-body" className="mt-4 text-[13px] leading-relaxed text-sub">
            {copy.body}
          </p>

          <div className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--border-hairline)]">
            {copy.steps.map((step, index) => (
              <div key={step} className="min-w-0 bg-[var(--bg-subtle)] px-3.5 py-3">
                <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-dim">
                  Step {index + 1}
                </p>
                <p className="mt-1 text-[11.5px] font-medium leading-snug text-main">{step}</p>
              </div>
            ))}
          </div>

          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <button
              ref={uploadRef}
              type="button"
              onClick={onUpload}
              className="btn-primary inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold sm:w-auto"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
              </svg>
              Upload holdings file
            </button>
            <button
              type="button"
              onClick={onSample}
              className="btn-ghost inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2.5 text-sm font-medium sm:w-auto"
            >
              Load sample portfolio
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-xl px-3 py-2 text-xs font-medium text-dim transition hover:bg-[var(--bg-hover)] hover:text-main sm:ml-auto"
            >
              Not now
            </button>
          </div>

          <p className="mt-4 text-[11px] leading-relaxed text-dim">
            Supports .xlsx, .xls, .csv, .ods and .tsv. You can switch files later from the workspace header.
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
