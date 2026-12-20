import type React from "react";

/**
 * Small editorial primitives shared by the Management and Tax Savings pages.
 * They keep the two redesigns visually consistent without touching the rest of
 * the workspace chrome.
 */

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function numberWord(n: number): string {
  if (!Number.isFinite(n) || n < 0) return String(n);
  const whole = Math.floor(n);
  if (whole < 20) return ONES[whole];
  if (whole < 100) {
    const tens = TENS[Math.floor(whole / 10)];
    const ones = whole % 10;
    return ones === 0 ? tens : `${tens}-${ONES[ones]}`;
  }
  return whole.toLocaleString("en-IN");
}

/** "Seventy", "Five", or the formatted digits above ninety-nine. */
export function countWord(n: number): string {
  const word = numberWord(n);
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function countWordLower(n: number): string {
  return numberWord(n);
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return n === 1 ? one : many;
}

export function joinWithAnd(parts: string[]): string {
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Display rupees with two decimals only when the paise are non-zero. */
const inrWhole = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const inrPaise = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function inrExact(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const rounded = Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;
  return Math.abs(rounded - Math.round(rounded)) > 0.004
    ? inrPaise.format(rounded)
    : inrWhole.format(rounded);
}

/** Shorten a legal company name for an editorial row while keeping it recognisable. */
export function displayCompanyName(name?: string | null): string | null {
  if (!name) return null;
  const trimmed = name.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  const short = trimmed
    .replace(/\s+(?:Private\s+)?Limited$/i, "")
    .replace(/\s+(?:Pvt\.?\s+)?Ltd\.?$/i, "")
    .trim();
  return short || trimmed;
}

export function Eyebrow({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={`text-[10px] font-semibold uppercase tracking-[0.16em] text-dim ${className}`}>{children}</p>
  );
}

export type StatTone = "main" | "accent" | "rose" | "amber" | "sub";

const STAT_TONE: Record<StatTone, string> = {
  main: "text-main",
  accent: "text-[var(--accent-text)]",
  rose: "text-[var(--rose-text)]",
  amber: "text-[var(--amber-text)]",
  sub: "text-sub",
};

/** One card, four cells separated by hairlines, wrapping 2×2 on phones. */
export function StatStrip({ children }: { children: React.ReactNode }) {
  return (
    <div className="surface-card overflow-hidden rounded-2xl">
      <div className="grid grid-cols-2 gap-px bg-[var(--border-hairline)] sm:grid-cols-4">{children}</div>
    </div>
  );
}

export function StatCell({
  label,
  value,
  caption,
  tone = "main",
}: {
  label: string;
  value: string;
  caption?: React.ReactNode;
  tone?: StatTone;
}) {
  return (
    <div className="min-w-0 bg-[var(--bg-surface)] px-4 py-4 sm:px-5">
      <p className="break-words text-[10px] font-semibold uppercase leading-snug tracking-[0.14em] text-dim">{label}</p>
      <p className={`money mt-2 break-words text-2xl font-semibold leading-none tracking-tight ${STAT_TONE[tone]}`}>
        {value}
      </p>
      {caption && <p className="mt-2 break-words text-[11px] leading-relaxed text-sub">{caption}</p>}
    </div>
  );
}

export function Chevron({ className = "" }: { className?: string }) {
  return (
    <svg
      className={`h-3.5 w-3.5 shrink-0 text-dim transition-transform duration-150 group-open:rotate-90 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
      aria-hidden
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
    </svg>
  );
}

export function SkeletonCard({ lines = 4 }: { lines?: number }) {
  return (
    <div className="surface-card min-w-0 rounded-2xl p-5" aria-hidden>
      <div className="h-3 w-28 animate-pulse rounded bg-[var(--bg-subtle)]" />
      <div className="mt-3 h-4 w-56 animate-pulse rounded bg-[var(--bg-subtle)]" />
      <div className="mt-4 space-y-2.5">
        {Array.from({ length: lines }).map((_, i) => (
          <div key={i} className="h-9 animate-pulse rounded-lg bg-[var(--bg-subtle)]" />
        ))}
      </div>
    </div>
  );
}
