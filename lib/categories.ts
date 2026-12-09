/**
 * Deterministic category tags and tone.
 *
 * The model is never asked to categorise its own output: a model can drift and
 * the same quote could get a different tag on a rerun. Every tag below is
 * derived by fixed keyword rules from the verified claim + quote, so the same
 * filing always produces the same tags.
 */

export const CATEGORIES = [
  "Margins & costs",
  "Demand & growth",
  "Competition & pricing",
  "Execution & delays",
  "Regulation & approvals",
  "Capital allocation",
  "People & leadership",
  "Balance sheet",
  "Other",
] as const;

export type Category = (typeof CATEGORIES)[number];

const RULES: Array<{ category: Category; re: RegExp }> = [
  {
    category: "Margins & costs",
    re: /\b(margin|opm|ebitda|gross margin|cost|costs|inflation|input price|commodity|freight|wage|salary|pricing pressure|discount|operating leverage|efficiency)\b/i,
  },
  {
    category: "Competition & pricing",
    re: /\b(competit|competitor|rival|market share|pricing|price war|discount|intensity|aggressive|new entrant)\b/i,
  },
  {
    category: "Execution & delays",
    re: /\b(delay|delayed|execution|ramp|ramp-up|timeline|commission|capacity|plant|facility|supply chain|shortage|disruption|downtime|implementation)\b/i,
  },
  {
    category: "Demand & growth",
    re: /\b(demand|growth|grew|volume|volumes|order book|orders|revenue|sales|expansion|new product|new products|customer addition|market|export|geograph|rural|urban|premiumi[sz]ation|uptick|recovery)\b/i,
  },
  {
    category: "Regulation & approvals",
    re: /\b(regulat|sebi|rbi|approval|licen[cs]e|compliance|policy|tariff|duty|tax|litigation|legal|environment|clearance|inspection)\b/i,
  },
  {
    category: "Capital allocation",
    re: /\b(capex|capital expenditure|buyback|dividend|acquisition|acquire|merger|investment|debt|borrowing|leverage|working capital|cash flow|free cash|fundraise|qip)\b/i,
  },
  {
    category: "Balance sheet",
    re: /\b(receivable|inventory|payable|provision|impairment|write-?off|net debt|cash balance|pledge|promoter)\b/i,
  },
  {
    category: "People & leadership",
    re: /\b(hiring|headcount|attrition|employee|employees|talent|leadership|ceo|cfo|management change|resignation|appoint)\b/i,
  },
];

export function categorize(text: string): Category {
  for (const rule of RULES) if (rule.re.test(text)) return rule.category;
  return "Other";
}

export interface ToneSummary {
  label: "Constructive" | "Cautious" | "Mixed" | "Balanced";
  summary: string;
}

export function toneFor(growthCount: number, riskCount: number): ToneSummary {
  if (growthCount === 0 && riskCount === 0) {
    return {
      label: "Balanced",
      summary: "No concrete positive or negative development passed quote verification this quarter.",
    };
  }
  if (growthCount >= 2 && riskCount === 0) {
    return {
      label: "Constructive",
      summary: `${growthCount} quote-verified positive development${growthCount === 1 ? "" : "s"} and no concrete red flag in the retrieved passages.`,
    };
  }
  if (riskCount >= 2 && growthCount === 0) {
    return {
      label: "Cautious",
      summary: `${riskCount} quote-verified pressure point${riskCount === 1 ? "" : "s"} and no concrete positive development in the retrieved passages.`,
    };
  }
  const lead = growthCount > riskCount ? "Constructive" : riskCount > growthCount ? "Cautious" : "Mixed";
  return {
    label: lead,
    summary: `${growthCount} verified positive development${growthCount === 1 ? "" : "s"} against ${riskCount} verified red flag${riskCount === 1 ? "" : "s"}. The filing is genuinely two-sided, not a one-line story.`,
  };
}
