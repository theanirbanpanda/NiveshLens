"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AnnouncementDays, AnnouncementsResponse, ApiError } from "@/lib/uiTypes";

interface HoldingInput {
  symbol: string;
  isin?: string | null;
  isEtf?: boolean;
}

export interface AnnouncementsState {
  data: AnnouncementsResponse | null;
  loading: boolean;
  error: string | null;
  days: AnnouncementDays;
  setDays: (days: AnnouncementDays) => void;
  retry: () => void;
}

/**
 * One fetch shared by the Overview preview and the Management feed, so the page
 * asks BSE once per window rather than once per component. The request is
 * asynchronous and cancelable: the Overview renders before this resolves.
 */
export function useAnnouncements(holdings: HoldingInput[]): AnnouncementsState {
  const [days, setDays] = useState<AnnouncementDays>(30);
  const [data, setData] = useState<AnnouncementsResponse | null>(null);
  const [loading, setLoading] = useState(holdings.length > 0);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  // Holdings arrive from the analysis response and keep a stable identity, but
  // guard against a re-analyse producing a new array with the same contents.
  const key = holdings
    .map((h) => `${h.symbol.toUpperCase()}:${h.isin ?? ""}:${h.isEtf ? 1 : 0}`)
    .join("|");
  const holdingsRef = useRef(holdings);
  holdingsRef.current = holdings;

  useEffect(() => {
    if (!key) {
      setLoading(false);
      setData(null);
      return;
    }

    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const res = await fetch("/api/announcements", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            holdings: holdingsRef.current.map((h) => ({
              symbol: h.symbol,
              isin: h.isin ?? null,
              isEtf: Boolean(h.isEtf),
            })),
            days,
          }),
          signal: controller.signal,
        });
        const json = (await res.json()) as AnnouncementsResponse & ApiError;
        if (!alive) return;
        if (!res.ok) {
          setData(null);
          setError(json.message ?? json.error ?? "The announcements feed could not be loaded.");
          return;
        }
        setData(json);
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setData(null);
        setError(err instanceof Error ? err.message : "The announcements feed could not be loaded.");
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
      controller.abort();
    };
  }, [key, days, nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);

  return { data, loading, error, days, setDays, retry };
}
