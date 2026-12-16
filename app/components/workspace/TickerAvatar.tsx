"use client";

/**
 * Deterministic ticker monogram.
 *
 * Uploaded portfolios use the same clean squircle treatment as the sample, so
 * no logo feed or hardcoded ticker list is needed: the symbol itself hashes to
 * one of eight pastel tints and the first two characters form the mark.
 */
const TINTS = 8;

function tintIndex(symbol: string): number {
  let hash = 0;
  for (let i = 0; i < symbol.length; i += 1) {
    hash = (hash * 31 + symbol.charCodeAt(i)) >>> 0;
  }
  return hash % TINTS;
}

export function TickerAvatar({
  symbol,
  size = "md",
}: {
  symbol: string;
  size?: "sm" | "md" | "lg";
}) {
  const mark = symbol.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
  const dimension = size === "sm" ? "h-7 w-7 text-[10px]" : size === "lg" ? "h-11 w-11 text-sm" : "h-9 w-9 text-[11px]";
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-[28%] font-semibold tracking-tight avatar-tint-${tintIndex(
        symbol.toUpperCase(),
      )} ${dimension}`}
    >
      {mark}
    </span>
  );
}
