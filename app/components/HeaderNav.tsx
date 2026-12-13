"use client";

import Link from "next/link";
import { SaveReportButton } from "../save-report-button";
import { ConnectAiPanel } from "./ConnectAiPanel";
import { usePortfolioPresence } from "./PortfolioPresence";

/**
 * Header actions. All three are hidden until a portfolio (sample or uploaded)
 * is on screen, because the MCP server, the eval proof and the PDF report only
 * make sense next to a workspace.
 */
export function HeaderNav() {
  const { hasPortfolio } = usePortfolioPresence();

  if (!hasPortfolio) return null;

  return (
    <nav className="flex shrink-0 items-center gap-2 text-sm sm:gap-4">
      <span className="hidden sm:block">
        <ConnectAiPanel label="MCP Server" />
      </span>
      <Link
        href="/evals"
        className="rounded-full border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-400"
      >
        Eval &amp; Trust Proof
      </Link>
      <span className="block">
        <SaveReportButton />
      </span>
    </nav>
  );
}
