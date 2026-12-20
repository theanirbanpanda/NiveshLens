/**
 * Presentation helpers shared by the workspace and the drawer.
 *
 * These format values that were already computed by the deterministic engines;
 * nothing here produces or adjusts a number.
 */

export const money2 = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Compact rupee label for headline tiles: ₹4.79 L, ₹1.25 Cr, ₹1,387. */
export function compactInr(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (abs >= 1_00_00_000) return `${sign}₹${(abs / 1_00_00_000).toFixed(2)} Cr`;
  if (abs >= 1_00_000) return `${sign}₹${(abs / 1_00_000).toFixed(2)} L`;
  return `${sign}₹${Math.round(abs).toLocaleString("en-IN")}`;
}

export const pctFmt = (n: number) => `${n >= 0 ? "" : "−"}${Math.abs(n).toFixed(2)}%`;

export const signedMoney = (n: number, format: Intl.NumberFormat) =>
  `${n >= 0 ? "+" : "−"}${format.format(Math.abs(n))}`;

export const tone = (n: number) => (n >= 0 ? "text-[var(--accent-text)]" : "text-rose-400");

export const SECTOR_COLORS = [
  "#c2572b",
  "#2d8f9e",
  "#4f7fb8",
  "#7c7fb0",
  "#a36c8a",
  "#b07a3c",
  "#6f8f4a",
  "#4a7f96",
  "#9a5b64",
  "#64748b",
];

export function isDatabaseFailure(res: Response, json: { detail?: string; error?: string }): boolean {
  // The Ask endpoint also answers 503 when every model provider fails. That is
  // a withheld answer, not a missing cache, and the panel must say so.
  if (json.detail?.startsWith("model_")) return false;
  return res.status === 503 || json.detail === "database_unavailable" || json.error === "DATABASE_UNAVAILABLE";
}

export function dateLabel(value: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

/** Statement dates are date-only, so they are read as local midnight. */
export function statementDateLabel(value?: string): string | null {
  if (!value) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}
