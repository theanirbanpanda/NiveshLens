"use client";

import type React from "react";

export type BadgeTone = "indexed" | "etf" | "unindexed" | "scan" | "asm" | "t2t" | "neutral";

const BADGE_CLASS: Record<BadgeTone, string> = {
  indexed: "tint-neutral",
  etf: "tint-neutral",
  unindexed: "tint-amber",
  scan: "tint-neutral",
  asm: "tint-rose",
  t2t: "tint-amber",
  neutral: "tint-neutral",
};

export function Badge({ tone, children }: { tone: BadgeTone; children: React.ReactNode }) {
  return (
    <span
      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${BADGE_CLASS[tone]}`}
    >
      {children}
    </span>
  );
}
