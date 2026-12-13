"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

/**
 * Tracks whether a portfolio is currently on screen.
 *
 * The header lives in the server-rendered layout while the portfolio state
 * lives in the client page, so the page publishes presence here and the header
 * shows its actions only while a workspace exists. Nothing is persisted: a
 * reload starts empty, exactly like the portfolio itself.
 */

interface PortfolioPresenceValue {
  hasPortfolio: boolean;
  setHasPortfolio: (active: boolean) => void;
}

const PortfolioPresenceContext = createContext<PortfolioPresenceValue | null>(null);

export function PortfolioPresenceProvider({ children }: { children: ReactNode }) {
  const [hasPortfolio, setHasPortfolio] = useState(false);
  const value = useMemo(() => ({ hasPortfolio, setHasPortfolio }), [hasPortfolio]);
  return <PortfolioPresenceContext.Provider value={value}>{children}</PortfolioPresenceContext.Provider>;
}

export function usePortfolioPresence(): PortfolioPresenceValue {
  const context = useContext(PortfolioPresenceContext);
  if (!context) {
    throw new Error("usePortfolioPresence must be used inside PortfolioPresenceProvider");
  }
  return context;
}

/** Renders children only while a portfolio is in the workspace. */
export function PortfolioPresenceGate({ children }: { children: ReactNode }) {
  const { hasPortfolio } = usePortfolioPresence();
  return hasPortfolio ? <>{children}</> : null;
}
