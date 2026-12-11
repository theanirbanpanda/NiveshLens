/**
 * Shared formatting + micro-visuals.
 *
 * `money` uses the Indian digit grouping the whole app relies on, so the panels
 * and the page never disagree about how a rupee amount is rendered.
 */

export const money = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

export function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-lg bg-white/[0.03] px-2.5 py-2">
      <p className="truncate text-[10px] uppercase tracking-wide text-slate-500">{label}</p>
      <p className="money mt-0.5 truncate text-xs font-semibold text-slate-200">{value}</p>
    </div>
  );
}

export function MiniBar({ value, max, tone: barTone = "emerald" }: { value: number; max: number; tone?: "emerald" | "rose" | "amber" | "sky" }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  const colors = {
    emerald: "bg-emerald-400",
    rose: "bg-rose-400",
    amber: "bg-amber-400",
    sky: "bg-sky-400",
  };
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/5">
      <div className={`h-full rounded-full ${colors[barTone]}`} style={{ width: `${pct}%` }} />
    </div>
  );
}
