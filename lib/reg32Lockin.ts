/**
 * SEBI Reg-32 proceeds utilisation and IPO lock-in overhang.
 *
 * All arithmetic is deterministic. The only model involvement upstream is
 * reading the annex table text; the sums, dates and overhang multiples are
 * computed here so a wrong OCR digit cannot silently become a wrong verdict.
 */

export interface UtilizationRowInput {
  objectName: string;
  originalAllocationCr: number | null;
  revisedAllocationCr: number | null;
  utilizedCumulativeCr: number | null;
  unutilizedCr: number | null;
  deviationFlag: boolean;
  monitoringAgencyRemarks: string | null;
}

export interface UtilizationRowCheck extends UtilizationRowInput {
  expectedRevisedCr: number | null;
  deltaCr: number | null;
  reconciles: boolean | null;
}

export interface UtilizationCheck {
  rows: UtilizationRowCheck[];
  totals: {
    originalCr: number;
    revisedCr: number;
    utilizedCr: number;
    unutilizedCr: number;
    unutilizedPct: number | null;
  };
  reconciledRows: number;
  checkedRows: number;
  allReconciled: boolean;
  tolerancePct: number;
}

const TOLERANCE_PCT = 0.5;

function num(n: number | null | undefined): number {
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

/**
 * `utilized + unutilized ≈ revised allocation` within ±0.5% of the revised
 * allocation. A row with a missing input is reported as unchecked, never as a
 * pass.
 */
export function reconcileUtilization(rows: UtilizationRowInput[]): UtilizationCheck {
  let originalCr = 0;
  let revisedCr = 0;
  let utilizedCr = 0;
  let unutilizedCr = 0;
  let reconciledRows = 0;
  let checkedRows = 0;

  const checked: UtilizationRowCheck[] = rows.map((row) => {
    originalCr += num(row.originalAllocationCr);
    revisedCr += num(row.revisedAllocationCr);
    utilizedCr += num(row.utilizedCumulativeCr);
    unutilizedCr += num(row.unutilizedCr);

    if (row.revisedAllocationCr === null || row.utilizedCumulativeCr === null || row.unutilizedCr === null) {
      return { ...row, expectedRevisedCr: null, deltaCr: null, reconciles: null };
    }
    const expected = row.utilizedCumulativeCr + row.unutilizedCr;
    const delta = expected - row.revisedAllocationCr;
    const base = Math.max(Math.abs(row.revisedAllocationCr), 1e-9);
    const ok = Math.abs(delta) / base <= TOLERANCE_PCT / 100;
    checkedRows += 1;
    if (ok) reconciledRows += 1;
    return { ...row, expectedRevisedCr: round2(expected), deltaCr: round2(delta), reconciles: ok };
  });

  return {
    rows: checked,
    totals: {
      originalCr: round2(originalCr),
      revisedCr: round2(revisedCr),
      utilizedCr: round2(utilizedCr),
      unutilizedCr: round2(unutilizedCr),
      unutilizedPct: revisedCr > 0 ? round2((unutilizedCr / revisedCr) * 100) : null,
    },
    reconciledRows,
    checkedRows,
    allReconciled: checkedRows > 0 && reconciledRows === checkedRows,
    tolerancePct: TOLERANCE_PCT,
  };
}

export function round2(n: number): number {
  return Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;
}

/* -------------------------------------------------------------- lock-ins */

export type DateSource = "exchange_notice" | "sebi_t3_estimate";

export type UnlockType = "anchor_30d" | "anchor_90d" | "pre_ipo_6m" | "promoter_18m";

export interface LockinEventInput {
  isin: string;
  listingDate: string | null;
  unlockDate: string;
  unlockType: UnlockType;
  unlockingShares: number | null;
  equityPct: number | null;
  dateSource: DateSource;
  sourceNote?: string | null;
  sourceUrl?: string | null;
}

export interface OverhangEvent extends LockinEventInput {
  daysUntil: number;
  status: "upcoming" | "elapsed";
  price: number | null;
  unlockValueInr: number | null;
  adv20d: number | null;
  overhangTradingDays: number | null;
  pctOfPortfolio: number | null;
}

export interface LockinSummary {
  asOf: string;
  events: OverhangEvent[];
  upcoming30: { count: number; valueInr: number; pctOfPortfolio: number };
  upcoming90: { count: number; valueInr: number; pctOfPortfolio: number };
  maxOverhangTradingDays: number | null;
  estimatedEvents: number;
  noticeEvents: number;
}

/** Previous trading session, weekends only (holidays are unknown offline). */
export function previousTradingDay(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  do {
    d.setUTCDate(d.getUTCDate() - 1);
  } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function addMonths(isoDate: string, months: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T00:00:00Z`).getTime();
  const b = new Date(`${toIso}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

/**
 * SEBI ICDR lock-in schedule. Allotment is modelled as the trading session
 * before listing (the prompt's T+3 convention), so the badge always says the
 * dates are estimated when no exchange notice is stored.
 */
export function sebiT3Lockins(args: {
  isin: string;
  listingDate: string;
  unlockingShares?: number | null;
  equityPct?: number | null;
  sourceUrl?: string | null;
}): LockinEventInput[] {
  const allotment = previousTradingDay(args.listingDate);
  const note = `Estimated from SEBI ICDR: allotment = listing date ${args.listingDate} minus one trading session (${allotment}).`;
  return [
    {
      isin: args.isin,
      listingDate: args.listingDate,
      unlockDate: addDays(allotment, 30),
      unlockType: "anchor_30d",
      unlockingShares: args.unlockingShares ?? null,
      equityPct: args.equityPct ?? null,
      dateSource: "sebi_t3_estimate",
      sourceNote: note,
      sourceUrl: args.sourceUrl ?? null,
    },
    {
      isin: args.isin,
      listingDate: args.listingDate,
      unlockDate: addDays(allotment, 90),
      unlockType: "anchor_90d",
      unlockingShares: args.unlockingShares ?? null,
      equityPct: args.equityPct ?? null,
      dateSource: "sebi_t3_estimate",
      sourceNote: note,
      sourceUrl: args.sourceUrl ?? null,
    },
    {
      isin: args.isin,
      listingDate: args.listingDate,
      unlockDate: addMonths(allotment, 6),
      unlockType: "pre_ipo_6m",
      unlockingShares: args.unlockingShares ?? null,
      equityPct: args.equityPct ?? null,
      dateSource: "sebi_t3_estimate",
      sourceNote: note,
      sourceUrl: args.sourceUrl ?? null,
    },
  ];
}

/**
 * `Unlock Overhang Ratio = unlocking shares / 20-day average daily volume`,
 * expressed in trading days of volume. A null ADV leaves the ratio null rather
 * than inventing a denominator.
 */
export function computeOverhang(args: {
  events: LockinEventInput[];
  asOf: string;
  priceByIsin: Map<string, number | null>;
  adv20dByIsin: Map<string, number | null>;
  portfolioValue: number;
  valueByIsin: Map<string, number>;
}): LockinSummary {
  const events: OverhangEvent[] = args.events
    .map((e) => {
      const daysUntil = daysBetween(args.asOf, e.unlockDate);
      const price = args.priceByIsin.get(e.isin) ?? null;
      const adv = args.adv20dByIsin.get(e.isin) ?? null;
      const shares = e.unlockingShares;
      const unlockValueInr = shares !== null && price !== null ? shares * price : null;
      return {
        ...e,
        daysUntil,
        status: daysUntil < 0 ? ("elapsed" as const) : ("upcoming" as const),
        price,
        unlockValueInr,
        adv20d: adv,
        overhangTradingDays: shares !== null && adv !== null && adv > 0 ? shares / adv : null,
        pctOfPortfolio:
          unlockValueInr !== null && args.portfolioValue > 0
            ? (unlockValueInr / args.portfolioValue) * 100
            : null,
      };
    })
    .sort((a, b) => a.unlockDate.localeCompare(b.unlockDate));

  const sumWindow = (days: number) => {
    const rows = events.filter((e) => e.daysUntil >= 0 && e.daysUntil <= days);
    const valueInr = rows.reduce((s, e) => s + (e.unlockValueInr ?? 0), 0);
    return {
      count: rows.length,
      valueInr,
      pctOfPortfolio: args.portfolioValue > 0 ? (valueInr / args.portfolioValue) * 100 : 0,
    };
  };

  const multiples = events
    .map((e) => e.overhangTradingDays)
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n));

  return {
    asOf: args.asOf,
    events,
    upcoming30: sumWindow(30),
    upcoming90: sumWindow(90),
    maxOverhangTradingDays: multiples.length > 0 ? Math.max(...multiples) : null,
    estimatedEvents: events.filter((e) => e.dateSource === "sebi_t3_estimate").length,
    noticeEvents: events.filter((e) => e.dateSource === "exchange_notice").length,
  };
}

export function unlockTypeLabel(type: string): string {
  switch (type) {
    case "anchor_30d":
      return "Anchor 30-day";
    case "anchor_90d":
      return "Anchor 90-day";
    case "pre_ipo_6m":
      return "Pre-IPO 6-month";
    case "promoter_18m":
      return "Promoter 18-month";
    default:
      return type;
  }
}
