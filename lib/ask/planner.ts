import {
  FILING_TOPIC_CATEGORIES,
  parseCount,
  parsePercentage,
  parseThresholdPct,
} from "./lexicon";
import {
  findHoldingsInQuestion,
  findSectorsInQuestion,
  matchTokens,
  questionTargetName,
} from "./entityLinker";
import type { AskHistoryItem, HoldingFacts, PortfolioFacts } from "./types";

export type IntentName =
  | "capability"
  | "explain"
  | "filing"
  | "promises"
  | "ipo"
  | "macro"
  | "scenario"
  | "surveillance"
  | "risks"
  | "comparison"
  | "holding_metric"
  | "holding_detail"
  | "holding_not_found"
  | "sector_exposure"
  | "sector_summary"
  | "sector_pnl"
  | "filter_profit_loss"
  | "performance"
  | "ranking_metric"
  | "holdings_list"
  | "count"
  | "coverage"
  | "etf"
  | "diversification"
  | "pe"
  | "promoter"
  | "fundamental_aggregate"
  | "tax"
  | "value"
  | "invested"
  | "pnl"
  | "summary"
  | "clarify";

export type MetricName =
  | "value"
  | "invested"
  | "pnl"
  | "return"
  | "weight"
  | "price"
  | "avg_price"
  | "qty"
  | "pe"
  | "roe"
  | "roce"
  | "debt_to_equity"
  | "market_cap"
  | "promoter"
  | "pledge"
  | "sales"
  | "opm";

export interface QueryPlan {
  rawQuestion: string;
  q: string;
  intent: IntentName;
  metric?: MetricName;
  direction?: "high" | "low";
  limit?: number;
  entities: HoldingFacts[];
  unknownNames: string[];
  sectors: string[];
  comparisonMetric?: MetricName;
  topic?: string;
  topicCategory?: string;
  shockPct?: number;
  shockDirection?: "down" | "up";
  filter?: "profit" | "loss" | "loss_threshold";
  thresholdPct?: number;
  filingIntent: boolean;
  targetName?: string | null;
  previous?: AskHistoryItem;
}

const FILING_WORDS =
  /\b(management|transcript|earnings call|conference call|filings?|annual report|red herring|prospectus|announcement|concall|investor presentation|management commentary)\b/;
const SAY_PATTERN =
  /\b(what|how) (did|does|has|have) .* (say|said|guide|guided|discuss|discussed|mention|mentioned|comment|commented|talk|talked|explain|explained|report|reported)\b/;

export function isFilingQuestion(q: string): boolean {
  return FILING_WORDS.test(q) || SAY_PATTERN.test(q);
}

export function isPromiseQuestion(q: string): boolean {
  return /\b(promis\w*|commitments?|promise ledger|delivery rate|walked back|quietly dropped|timeline slipped|audit status|guidance track)\b/.test(q);
}

export function isIpoQuestion(q: string): boolean {
  return /\b(ipo|lock[- ]?in|lock in|reg[- ]?32|unlock\w*|overhang|ipo proceeds|proceeds utilisation|proceeds utilization)\b/.test(q);
}

export function isMacroQuestion(q: string): boolean {
  return /\b(gold|silver|bullion|crude|oil|petrochem|tariff|export|us-eu|capex|data[- ]cent(?:er|re)|power demand|grid|rbi|unsecured credit|macro|factor|theme exposure|hidden exposure|true exposure|contagion|cluster)\b/.test(q);
}

export function isScenarioQuestion(q: string): boolean {
  return (
    /\b(what happens if|what if|impact if|if\b.*\b(fall|falls|drop|drops|crash|correct|correction|rise|rises|up|down|shock|fall by|drop by)\b)\b/.test(q) ||
    /\b(stress test|stress[- ]test|scenario|shock)\b/.test(q)
  );
}

export function detectMetric(q: string): MetricName | null {
  if (/\b(avg|average|buy|purchase|entry)\s*(price|cost)\b|\bprice (?:i|did i) (?:pay|buy)\b|\bwhat did i buy .* at\b/.test(q)) return "avg_price";
  if (/\bhow many (?:shares|units)\b|\bquantity\b|\bunits do i\b|\bshares do i\b/.test(q)) return "qty";
  if (/\bp\/e\b|\bpe ratio\b|\bprice to earnings\b|\bprice-earnings\b|\bvaluation multiple\b|\btrailing pe\b|\bpe\b/.test(q)) return "pe";
  if (/\broce\b|\breturn on capital employed\b/.test(q)) return "roce";
  if (/\broe\b|\breturn on equity\b/.test(q)) return "roe";
  if (/\bdebt to equity\b|\bdebt\/equity\b|\bd\/e\b|\bleverage\b|\bnet debt\b|\bdebt\b/.test(q)) return "debt_to_equity";
  if (/\bmarket cap\b|\bmarket capitali[sz]ation\b|\bmcap\b/.test(q)) return "market_cap";
  if (/\bpledge\w*\b/.test(q)) return "pledge";
  if (/\bpromoter\b/.test(q)) return "promoter";
  if (/\b(?:opm|operating margin|operating profitability|ebitda margin)\b/.test(q)) return "opm";
  if (/\b(?:sales|revenue|quarterly|quarters?|qoq|yoy)\b/.test(q)) return "sales";
  if (/\b(?:price|ltp|share price|trading at|current rate)\b/.test(q)) return "price";
  return null;
}

function detectRankingMetric(q: string): MetricName | null {
  if (/\bp\/e\b|\bpe ratio\b|\bprice to earnings\b|\bvaluation multiple\b|\btrailing pe\b|\bpe\b|\bcheapest\b|\bmost expensive\b/.test(q)) return "pe";
  if (/\broce\b|\breturn on capital employed\b/.test(q)) return "roce";
  if (/\broe\b|\breturn on equity\b/.test(q)) return "roe";
  if (/\bdebt to equity\b|\bd\/e\b|\bleverage\b|\bdebt\b/.test(q)) return "debt_to_equity";
  if (/\bmarket cap\b|\bmcap\b|\bmarket capitali[sz]ation\b/.test(q)) return "market_cap";
  if (/\bpromoter\b/.test(q)) return "promoter";
  if (/\bweight\b|\ballocation\b|\bexposure\b/.test(q)) return "weight";
  if (/\breturn\b|\breturns\b|\bperformance\b|\bp&l\b|\bpnl\b|\bprofit\b|\bgain\b|\bloss\b/.test(q)) return "return";
  if (/\bpnl\b|\babsolute (?:profit|gain|loss|pnl)\b/.test(q)) return "pnl";
  if (/\bvalue\b|\bworth\b|\bsize\b|\bbiggest\b|\blargest\b/.test(q)) return "value";
  return null;
}

function topicFor(q: string): { topic?: string; topicCategory?: string } {
  for (const t of FILING_TOPIC_CATEGORIES) {
    if (t.re.test(q)) {
      return { topic: t.keywords.join(" "), topicCategory: t.category };
    }
  }
  return {};
}

function rowsFor(holdings: HoldingFacts[], factsHoldings: PortfolioFacts["holdings"], intel: PortfolioFacts["intel"], q: string): HoldingFacts[] {
  const found = findHoldingsInQuestion(q, factsHoldings, intel);
  return found
    .map((h) => holdings.find((r) => r.upper === h.symbol.toUpperCase()))
    .filter((r): r is HoldingFacts => Boolean(r));
}

function isCapability(q: string): boolean {
  return (
    /^(help|hi|hello|hey|namaste)[!.?\s]*$/.test(q) ||
    /^(what can you|how can you|what questions|what do you do|who are you|capabilit|what should i ask)/.test(q)
  );
}

function isExplainFollowup(q: string): boolean {
  return /^(why|why\?|how did you (?:get|calculate|compute|arrive)|how was (?:that|this) calculated|how do you know|how did you know|explain(?: that| this)?|show (?:the )?(?:calculation|math|working)|source\??|based on what)\b/.test(q);
}

function wantsSummary(q: string): boolean {
  return (
    /\b(summar\w*|overview|snapshot|breakdown|what do i own|how is my portfolio|how am i doing|tell me about my portfolio|analyse my portfolio|analyze my portfolio|portfolio summary|portfolio overview|how does my portfolio look)\b/.test(q) ||
    /^(?:show|tell me about|describe|review)?\s*(?:my\s+)?portfolio\s*$/.test(q) ||
    /\breview my portfolio\b/.test(q)
  );
}

function asksComparison(q: string): boolean {
  return /\b(vs|versus|compare|comparing|comparison|difference between|diff between|better than|bigger than|larger than|higher than|lower than)\b/.test(q);
}

function metricDirect(q: string): boolean {
  return /\b(highest|lowest|most|least|max|max\b|maximum|minimum|top|bottom|rank|ranked|sort|sorted|which|who)\b/.test(q);
}

function asksLossThreshold(q: string): boolean {
  return (
    /\b(down|fall|fell|loss|negative|below|more than|above|over|at least)\b/.test(q) &&
    /\b(?:more than|above|over|at least|down|below|less than|under)\s*\d+(?:\.\d+)?\s*(?:%|percent\b|per\s+cent\b)/.test(q)
  );
}

export function planQuestion(args: {
  rawQuestion: string;
  q: string;
  facts: PortfolioFacts;
  filingIntent?: boolean;
}): QueryPlan {
  const { rawQuestion, q, facts } = args;
  const filingIntent = args.filingIntent ?? isFilingQuestion(q);
  const promiseIntent = isPromiseQuestion(q);
  const ipoIntent = isIpoQuestion(q);
  // Promise/IPO questions often mention "management"; keep entity resolution
  // active for them even though they also look like filing questions.
  const resolveEntities = !filingIntent || promiseIntent || ipoIntent;
  const entities = resolveEntities ? rowsFor(facts.rows, facts.holdings, facts.intel, q) : [];
  const sectors = filingIntent ? [] : findSectorsInQuestion(q, facts.holdings);
  const targetName = filingIntent ? null : questionTargetName(q);
  const base: QueryPlan = {
    rawQuestion,
    q,
    intent: "clarify",
    entities,
    unknownNames: [],
    sectors,
    filingIntent,
    targetName,
  };
  const history = facts.history;
  const last = history[history.length - 1];

  // ---- follow-ups ---------------------------------------------------------
  if (last && isExplainFollowup(q)) {
    return { ...base, intent: "explain", previous: last, entities: [] };
  }
  if (
    last &&
    /\b(those|them|both|these|the two|the pair)\b/.test(q) &&
    asksComparison(q) &&
    (last.entities?.length ?? 0) >= 2
  ) {
    const prevRows = last.entities!.map((s) => facts.bySymbol.get(s.toUpperCase())).filter((r): r is HoldingFacts => Boolean(r));
    if (prevRows.length >= 2) {
      return { ...base, intent: "comparison", entities: prevRows, q: q.replace(/\b(compare|vs|versus)\b.*$/, "").trim() || q };
    }
  }
  if (last && /\b(?:top|bottom|first|show|list)\s+\d+\b/.test(q) && !entities.length && !sectors.length && /\b(?:instead|now|top|bottom)\b/.test(q)) {
    return { ...base, intent: "holdings_list", limit: parseCount(q, 5), direction: /\bbottom|smallest|lowest\b/.test(q) ? "low" : "high" };
  }
  if (/^(?:what about|and what about|how about|what of|and)\b/.test(q) && !entities.length && !sectors.length) {
    // fall through to generic capability if nothing resolvable
  }

  if (isCapability(q)) return { ...base, intent: "capability", entities: [] };

  // ---- filing / promises / IPO / macro / scenario / surveillance ---------
  // Promises and IPO accountability are checked before the generic filing
  // intent because "What promises did management make?" contains "management".
  if (promiseIntent) return { ...base, intent: "promises" };
  if (ipoIntent) return { ...base, intent: "ipo" };
  if (filingIntent) {
    const entityRows = rowsFor(facts.rows, facts.holdings, facts.intel, q);
    const topic = topicFor(q);
    return { ...base, intent: "filing", entities: entityRows, ...topic };
  }
  // "What about Reliance?" / "and TCS?" follow-up while a named entity was
  // already resolved into base.entities above.
  if (isScenarioQuestion(q)) {
    const pct = parsePercentage(q) ?? 15;
    const up = /\b(rise|rises|rally|up|gain|gains|increase|appreciate|go up)\b/.test(q) && !/\b(fall|falls|drop|drops|crash|correct|correction|down|fall by|drop by)\b/.test(q);
    return {
      ...base,
      intent: "scenario",
      shockPct: pct,
      shockDirection: up ? "up" : "down",
    };
  }
  if (/\b(asm|gsm|t2t|surveillance|trade[- ]to[- ]trade)\b/.test(q)) {
    return { ...base, intent: "surveillance" };
  }
  if (isMacroQuestion(q)) {
    return { ...base, intent: "macro" };
  }

  // ---- tax ----------------------------------------------------------------
  if (
    /\b(tax|taxes|stcg|ltcg|capital gains?|harvest\w*|tax saving|tax loss|advance tax|holding period)\b/.test(q) ||
    (/\b(short[- ]term|long[- ]term)\b/.test(q) && /\b(gains?|loss(?:es)?|tax)\b/.test(q)) ||
    /\boffset\b.*\b(?:loss|gain)/.test(q)
  ) {
    return { ...base, intent: "tax", entities };
  }

  // Realised/booked P&L, dividends and XIRR are not present in a broker
  // holdings snapshot. Answer honestly instead of showing unrealised figures
  // or filing values under the same label.
  if (
    (/\b(?:realis|realiz)(?:ed|ed)\b|\bbooked (?:profit|gain|loss)\b/.test(q) &&
      /\b(?:profit|gain|loss|pnl|p&l|income)\b/.test(q)) ||
    /\b(?:dividends?|xirr|irr|cagr)\b/.test(q)
  ) {
    const topic = /\b(?:dividends?|xirr|irr|cagr)\b/.test(q) ? "not_in_file" : "realised";
    return { ...base, intent: "clarify", topic, entities: [] };
  }

  // ---- comparison ---------------------------------------------------------
  const compareIntent =
    !filingIntent &&
    (asksComparison(q) ||
      (entities.length >= 2 &&
        (/\bor\b/.test(q) ||
          /\b(which|better|bigger|larger|smaller|higher|lower|more|less)\b/.test(q))) ||
      (entities.length >= 2 && /\b(exposure|weight|value|worth|profit|loss|return|pnl|p&l)\b/.test(q)) ||
      (sectors.length >= 2 && /\b(which|better|bigger|larger|more|less|compare|vs)\b/.test(q)));
  if (compareIntent) {
    const metric = detectRankingMetric(q) ?? detectMetric(q) ?? undefined;
    const unknown = entities.length < 2 && sectors.length < 2 ? matchTokens(q).filter((t) => !t.includes("vs")) : [];
    let compareRows = entities;
    if (compareRows.length < 2 && /\b(top|biggest|largest|two|2|first|second)\b/.test(q) && !sectors.length) {
      const n =
        /\b(top|first)\s+(\d+)\b/.exec(q)?.[2] === "2" ||
        /\b(two|both|top\s+two|top\s+2)\b/.test(q)
          ? 2
          : /\b(three|top\s+three|top\s+3)\b/.test(q)
            ? 3
            : 2;
      if (facts.rows.length >= 2) compareRows = facts.rows.slice(0, n);
    }
    return { ...base, intent: "comparison", entities: compareRows, comparisonMetric: metric, unknownNames: unknown };
  }

  // ---- named holding ------------------------------------------------------
  if (entities.length >= 1) {
    const metric = detectMetric(q);
    if (metric) return { ...base, intent: "holding_metric", metric };
    if (
      /\b(exposure|weight|percentage|percent|how much|worth|value|position|holding|hold|have|own|invested|profit|loss|pnl|p&l|return|gain|rank|tell me|about)\b/.test(
        q,
      ) ||
      q.split(/\s+/).length <= 3
    ) {
      return { ...base, intent: "holding_detail" };
    }
    return { ...base, intent: "holding_detail" };
  }

  // ---- "what about IT?" / "and auto?" follow syntax -----------------------
  const aboutPrefix = /^(?:what about|and what about|how about|what of|and)\s+(.+?)\??$/.exec(q);
  if (aboutPrefix) {
    const tail = aboutPrefix[1];
    if (sectors.length > 0) return { ...base, intent: "sector_exposure" };
    const tailRows = rowsFor(facts.rows, facts.holdings, facts.intel, tail);
    if (tailRows.length > 0) return { ...base, intent: "holding_detail", entities: tailRows };
  }

  // ---- named sector -------------------------------------------------------
  if (sectors.length > 0) {
    if (/\b(profit|pnl|p&l|gain|loss|return|performing|perform|best|worst)\b/.test(q)) {
      return { ...base, intent: "sector_pnl" };
    }
    if (
      /\b(exposure|weight|percentage|percent|how much|value|worth|position|holding|invested|largest|biggest|allocation)\b/.test(
        q,
      ) ||
      /^(?:what about|and what about|how about|and)\b/.test(q)
    ) {
      return { ...base, intent: "sector_exposure" };
    }
    if (/\b(which|what)\b.*\b(sector|industry)\b/.test(q)) {
      return { ...base, intent: "sector_summary" };
    }
    return { ...base, intent: "sector_exposure" };
  }

  // ---- unknown stock presence --------------------------------------------
  if (
    targetName &&
    /\b(exposure|position|holding|weight|percentage|percent|how much|invested|own|have|holding|in my portfolio|part of)\b/.test(
      q,
    )
  ) {
    return { ...base, intent: "holding_not_found" };
  }

  // ---- profit/loss filters ------------------------------------------------
  if (asksLossThreshold(q)) {
    return {
      ...base,
      intent: "filter_profit_loss",
      filter: "loss_threshold",
      thresholdPct: parseThresholdPct(q) ?? 20,
      limit: parseCount(q, 10),
    };
  }
  const countQuestion = /\b(how many|number of|count)\b/.test(q);
  if (
    (/\b(loss|losing|losers?|down|negative|red)\b/.test(q) &&
      (countQuestion || /\b(which|what|list|show|total|how much|holdings?|stocks?|positions?|am i)\b/.test(q)) &&
      !/\boverall profit\b|\bnet profit\b/.test(q)) ||
    /\bhow much am i (?:losing|losing money|down|in loss)\b/.test(q) ||
    /\btotal (?:unrealised |unrealized )?loss\b/.test(q)
  ) {
    if (/\bprofit and loss\b|\bprofit & loss\b|\bpnl\b|\bp&l\b/.test(q) && !/\bloss(?:es)?\b|\blosing\b/.test(q)) {
      // overall P&L below
    } else {
      return {
        ...base,
        intent: "filter_profit_loss",
        filter: "loss",
        limit: parseCount(q, 10),
        topic: countQuestion ? "count" : undefined,
      };
    }
  }
  if (
    /\b(profit(?:able)?|gainers?|winners?|winning|up|positive|green)\b/.test(q) &&
    (countQuestion || /\b(which|what|list|show|holdings?|stocks?|positions?|am i)\b/.test(q)) &&
    !/\boverall profit\b|\bnet profit\b|\bwhat is my profit\b|\bhow much (?:have i|am i) (?:made|profit)\b/.test(q) &&
    !/\bprofit and loss\b|\bprofit & loss\b/.test(q)
  ) {
    if (/\bwhich stocks? are (?:in|making) (?:a )?(?:profit|gain)\b|\bprofitable holdings\b|\bhow many .* (?:profit|gain)\b|\b(?:profit|gain)(?:-| )making\b|\bwhich .* (?:are )?in (?:profit|gain)\b/.test(q)) {
      return {
        ...base,
        intent: "filter_profit_loss",
        filter: "profit",
        limit: parseCount(q, 10),
        topic: countQuestion ? "count" : undefined,
      };
    }
  }

  // ---- risk / health ------------------------------------------------------
  if (
    /\b(red flags?|flags?|health|risky|riskiest|risk\w*)\b/.test(q) &&
    !/\brisk[- ]free\b/.test(q)
  ) {
    return { ...base, intent: "risks", limit: parseCount(q, 3) };
  }

  // ---- performance --------------------------------------------------------
  const genericOverallPnl =
    /^(?:what(?:'s| is| was)?|how much(?: is| was)?|tell me)\b.*\b(?:my|overall|total|portfolio)\b.*\b(?:return|returns|profit|loss|gain|pnl|p&l)\b/.test(
      q,
    ) &&
    !/\b(best|worst|which holding|top|bottom|performer|performing|doing|made me)\b/.test(q);
  const performanceAsk =
    (/\b(best|worst|top|bottom|biggest|largest|highest|lowest|which|what)\b/.test(q) &&
      /\b(performer|performers|performance|performed|performing|return|returns|pnl|p&l|profit|loss|gain|gainers?|losers?|gained|lost|contribution|contributor|contributors|contribute|drive|drives|driver|drivers)\b/.test(
        q,
      ) &&
      !/\b(overall|total|portfolio)\b.*\b(profit|loss|pnl|p&l|gain|return)\b/.test(q) &&
      !/\bwhich sector\b|\bsector\b/.test(q)) ||
    /\b(?:best|worst)\s+(?:performing\s+)?(?:holding|stock|position|performer|bet)\b/.test(q) ||
    /\b(?:doing|performed|performing)\s+(?:badly|poorly|well|great)\b/.test(q) ||
    /\bmade me (?:the )?(?:most|least) money\b/.test(q) ||
    /\b(which|what) holding drives? my returns? most\b/.test(q);
  if (performanceAsk && !genericOverallPnl) {
    const wording = /\btop\s+\d+\s+(?:gainers?|losers?|performers?)\b|\b(?:gainers?|losers?)\b.*\b(top|list|which|what)\b|\btop \d+ (?:stocks?|holdings?) by (?:return|pnl|p&l|profit|gain|loss|performance)\b/.test(q);
    return {
      ...base,
      intent: "performance",
      limit: parseCount(q, 5),
      direction: /\bworst|losers?|biggest loss|largest loss|bottom|lowest|badly|poorly|least\b/.test(q) ? "low" : "high",
      metric: /\bpercentage|percent|return\b/.test(q) ? "return" : "pnl",
      topic: wording ? "top_list" : undefined,
    };
  }

  // ---- ranking metric -----------------------------------------------------
  const rankMetric = detectRankingMetric(q);
  if (
    rankMetric &&
    metricDirect(q) &&
    !/\bsector\b|\bindustry\b/.test(q) &&
    /\b(highest|lowest|most|least|max|maximum|minimum|biggest|smallest|top|bottom|rank|sort|cheapest|expensive|best|worst)\b/.test(q)
  ) {
    return {
      ...base,
      intent: "ranking_metric",
      metric: rankMetric,
      direction: /\b(lowest|least|smallest|bottom|minimum|min|cheapest|worst)\b/.test(q) ? "low" : "high",
      limit: parseCount(q, 1),
    };
  }

  // ---- holdings list / count ---------------------------------------------
  if (
    /\b(top|largest|biggest|highest|smallest|bottom|list|show|all)\b.*\b(holdings?|stocks?|positions?|allocations?|companies)\b|^(?:what|which)\b.*\b(?:are|is)\b.*\b(?:my|the)\b.*\b(holdings?|stocks?|positions?|companies)\b|\b(?:what|which)\b.*\b(?:holdings?|stocks?|positions?|companies)\b.*\b(?:do i|i)\s+(?:own|have|hold)\b|\b(?:holdings?|stocks?|positions?|companies)\b.*\b(top|largest|biggest|highest|smallest|bottom|list|all)\b/.test(
      q,
    )
  ) {
    const wantsAll =
      (/\ball\b|\blist\b/.test(q) && !/\btop\s+\d+\b/.test(q)) ||
      /\b(?:what|which)\b.*\b(?:holdings?|stocks?|positions?|companies)\b.*\b(?:do i|i)\s+(?:own|have|hold)\b/.test(q) ||
      /\b(?:what|which)\s+(?:are|is)\s+(?:my|the)\s+(?:holdings?|stocks?|positions?|companies)\b/.test(q);
    const singular =
      !wantsAll &&
      !/\b(top|first|bottom|last|show|list|give|get)\s+\d+\b|\b(top|bottom)\s+(two|three|four|five|ten)\b/.test(q) &&
      /\b(?:biggest|largest|highest|top|best|smallest|lowest|bottom)\s+(?:holding|stock|position|company|bet)\b/.test(q);
    const limit = wantsAll
      ? Math.min(facts.rows.length, 20)
      : singular
        ? 1
        : parseCount(q, 5);
    return {
      ...base,
      intent: "holdings_list",
      limit,
      direction: /\b(smallest|bottom|lowest)\b/.test(q) ? "low" : "high",
      topic: wantsAll ? "all" : "top",
    };
  }
  if (countQuestion && /\b(holdings?|stocks?|positions?|companies|etfs?|equity)\b/.test(q)) {
    if (/\b(etfs?|equity|stocks?)\b/.test(q) && /\bhow many\b/.test(q) && /\b(etfs?|equity)\b/.test(q)) {
      // covered by count executor
    }
    return { ...base, intent: "count" };
  }

  // ---- coverage -----------------------------------------------------------
  if (
    /\b(coverage|covered|how many .* (?:have|with|cover)|which holdings? have|data available|indexed)\b/.test(q) &&
    /\b(pe|p\/e|fundamental|fundamentals|data|indexed|brief|briefs|coverage)\b/.test(q)
  ) {
    return { ...base, intent: "coverage" };
  }

  // ---- ETF ----------------------------------------------------------------
  if (/\betfs?\b|\bexchange traded\b/.test(q)) {
    return { ...base, intent: "etf", limit: parseCount(q, 20) };
  }

  // ---- diversification / concentration -----------------------------------
  if (/\b(concentrat\w*|diversif\w*|hhi|top two|top 2)\b/.test(q)) {
    return { ...base, intent: "diversification" };
  }

  // ---- generic P/E / promoter / fundamentals ------------------------------
  const metric = detectMetric(q);
  if (metric === "pe" || /\bportfolio p\/e\b|\bweighted p\/e\b|\bvaluation multiple\b/.test(q)) {
    return { ...base, intent: "pe" };
  }
  if (metric === "promoter" || metric === "pledge" || /\b(promoter|pledge|pledging)\b/.test(q)) {
    return { ...base, intent: "promoter", entities };
  }
  if (metric) {
    return { ...base, intent: "fundamental_aggregate", metric };
  }

  // ---- generic sector summary --------------------------------------------
  // Resolved before the overall P&L block so "What are my sector returns?"
  // reports each sector instead of the portfolio total.
  if (/\b(sectors?|industr(?:y|ies))\b/.test(q)) {
    if (/\b(profit|pnl|p&l|gain|loss|return|returns|performing|perform)\b/.test(q)) return { ...base, intent: "sector_pnl" };
    return { ...base, intent: "sector_summary" };
  }

  // ---- value / invested / P&L --------------------------------------------
  const asksValue =
    /\b(total|overall|current|market|portfolio)\b.*\b(value|worth)\b|\bportfolio worth\b|\bnet worth\b|\bhow much\b.*\b(worth|value)\b|\bhow much (?:money )?do i (?:have|hold)\b|\b(my|portfolio)\s+total\b|\b(my|portfolio)\b.*\bworth\b|\bwhat is my portfolio\b/.test(
      q,
    );
  const asksInvested =
    /\b(invested|investment amount|amount invested|cost basis|capital deployed|how much (have i|did i) (invest|put)|(?:total|overall|my)\s+investment\b|how much did i put in)\b/.test(
      q,
    );
  const asksPnl =
    /\b(profit|loss|p&l|pnl|gains?|returns?|performance|roi)\b/.test(q) ||
    /\breturn on investment\b/.test(q) ||
    /\bam i (?:in )?(profit|loss)\b/.test(q) ||
    /\bam i making (?:money|a profit|a loss)\b/.test(q) ||
    /\bhow (much|is my).*(made|lost|gain|profit)\b/.test(q);
  if (asksInvested) return { ...base, intent: "invested" };
  if (asksPnl && !asksValue) return { ...base, intent: "pnl" };
  if (asksValue) return { ...base, intent: "value" };

  // ---- generic sector summary --------------------------------------------
  if (/\b(sectors?|industr(?:y|ies))\b/.test(q)) {
    if (/\b(profit|pnl|p&l|gain|loss|return)\b/.test(q)) return { ...base, intent: "sector_pnl" };
    return { ...base, intent: "sector_summary" };
  }

  // Explicit summary / overview requests.
  if (wantsSummary(q)) return { ...base, intent: "summary" };

  // A portfolio-related question that did not match a narrower intent still
  // gets the deterministic arithmetic view rather than a bare refusal.
  const portfolioRelated =
    /\b(portfolio|holding|holdings|stock|stocks|position|positions|invest|invested|investment|value|worth|profit|loss|return|sectors?|industr(?:y|ies)|diversif\w*|concentrat\w*|exposure|weight|allocation|etf|pnl|p&l|gain|performer|tax|risk|own)\b/.test(
      q,
    );
  if (portfolioRelated) return { ...base, intent: "summary" };

  return { ...base, intent: "clarify" };
}
