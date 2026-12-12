"use client";

import { useEffect, useState } from "react";
import type { ContagionResult } from "@/lib/contagionEngine";
import type { IpoAccountabilityResponse, PromiseLedgerResponse } from "../IpoAccountabilityPanel";
import type { ApiHolding, ApiError } from "@/lib/uiTypes";

/**
 * Fetches the three deterministic engines once per portfolio shape:
 * contagion X-ray, IPO accountability (lock-ins + Reg-32) and the promise
 * ledger. A failure is reported, never replaced with placeholder numbers.
 */
export function useDiagnostics(holdings: ApiHolding[]) {
  const [contagion, setContagion] = useState<ContagionResult | null>(null);
  const [ipo, setIpo] = useState<IpoAccountabilityResponse | null>(null);
  const [ledger, setLedger] = useState<PromiseLedgerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const requestKey = holdings
    .map((h) => `${h.symbol}:${h.isin}:${Math.round(h.currentValue)}`)
    .join("|");

  useEffect(() => {
    // An empty workspace has nothing to analyse; fetching here would only cause
    // the engines to reject an empty holdings array.
    if (holdings.length === 0) {
      setLoading(false);
      setContagion(null);
      setIpo(null);
      setLedger(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    const payload = holdings.map((h) => ({
      symbol: h.symbol,
      isin: h.isin,
      sector: h.sector,
      currentValue: h.currentValue,
      weightPct: h.weightPct,
      isEtf: h.isEtf,
    }));
    const post = (url: string) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ holdings: payload }),
      });

    void Promise.all([post("/api/contagion"), post("/api/ipo-accountability"), post("/api/promise-ledger")])
      .then(async ([cRes, iRes, lRes]) => {
        const cJson = (await cRes.json()) as ContagionResult & ApiError;
        const iJson = (await iRes.json()) as IpoAccountabilityResponse & ApiError;
        const lJson = (await lRes.json()) as PromiseLedgerResponse & ApiError;
        if (cancelled) return;
        if (!cRes.ok || !iRes.ok || !lRes.ok) {
          setError(
            [cJson, iJson, lJson]
              .map((j) => j.message ?? j.error)
              .filter(Boolean)
              .slice(0, 1)
              .join(" ") || "The diagnostic engines could not be reached.",
          );
        }
        if (cRes.ok) setContagion(cJson);
        if (iRes.ok) setIpo(iJson);
        if (lRes.ok) setLedger(lJson);
      })
      .catch(() => {
        if (!cancelled) setError("The diagnostic engines could not be reached. Retry in a moment.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // The portfolio shape is the cache key; holdings identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  return { contagion, ipo, ledger, loading, error };
}
