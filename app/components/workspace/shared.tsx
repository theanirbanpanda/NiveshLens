"use client";

import type React from "react";

export type BadgeTone = "indexed" | "etf" | "unindexed" | "scan" | "asm" | "t2t" | "neutral";

const BADGE_CLASS: Record<BadgeTone, string> = {
  indexed: "bg-emerald-400/10 text-emerald-300",
  etf: "bg-sky-400/10 text-sky-300",
  unindexed: "bg-amber-400/10 text-amber-300",
  scan: "bg-white/10 text-slate-300",
  asm: "bg-rose-400/10 text-rose-300",
  t2t: "bg-amber-400/10 text-amber-300",
  neutral: "bg-white/5 text-slate-400",
};

export function Badge({ tone, children }: { tone: BadgeTone; children: React.ReactNode }) {
  return (
    <span
      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${BADGE_CLASS[tone]}`}
    >
      {children}
    </span>
  );
}

export function Kpi({
  label,
  children,
  alert,
}: {
  label: string;
  children: React.ReactNode;
  alert?: "amber" | "rose" | null;
}) {
  const border =
    alert === "rose"
      ? "border-rose-400/30 bg-rose-400/[0.05]"
      : alert === "amber"
        ? "border-amber-400/25 bg-amber-400/[0.05]"
        : "border-white/10 bg-[#121821]";
  return (
    <div className={`min-w-0 rounded-2xl border p-3.5 sm:p-4 ${border}`}>
      <p className="break-words text-[10px] font-medium uppercase tracking-wide text-slate-500 sm:text-[11px]">
        {label}
      </p>
      <div className="mt-1.5 min-w-0">{children}</div>
    </div>
  );
}
