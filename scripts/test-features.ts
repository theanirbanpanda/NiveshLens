import { loadEnv } from "../lib/env";
import { computeContagion, deterministicEtfEdges, SCENARIOS, type ContagionHolding } from "../lib/contagionEngine";
import { verifyQuote } from "../lib/verify";
import type { RetrievedChunk } from "../lib/retrieval";
import type { RiskEdge } from "../lib/riskGraph";
import {
  addDays,
  addMonths,
  computeOverhang,
  previousTradingDay,
  reconcileUtilization,
  sebiT3Lockins,
} from "../lib/reg32Lockin";
import { auditPromise, classifyCommitment, type AuditObservation, type PromiseRecord } from "../lib/promiseLedger";
import { NOT_MENTIONED, isAbsenceStatement, questionCoverage } from "../lib/agents";
import { checkAdviceIntent, shouldEscalateToModel } from "../lib/guardrail";
import { verifyGeneratedText } from "../lib/verifier";
import { computeTax, type TaxHoldingInput } from "../lib/taxEngine";
import { classifyFiling } from "../lib/announcementClassify";

/**
 * Deterministic feature gate for Prompt 2.
 *
 *   npm run test:features
 *
 * No model is called and no data is invented: every input is either a hand
 * calculation with a known answer or a real Pine Labs figure already verified
 * against the exchange circular and the CARE Ratings Reg-32 report.
 */

interface Result {
  group: string;
  name: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
function check(group: string, name: string, pass: boolean, detail: string) {
  results.push({ group, name, pass, detail });
}
const close = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol;

/* ------------------------------------------------------------------ contagion */

function edge(overrides: Partial<RiskEdge> & Pick<RiskEdge, "factor_id" | "polarity">): RiskEdge {
  return {
    exposure_pct_if_disclosed: null,
    severity: 2,
    verbatim_quote: "Deterministic test edge with a verbatim-shaped quote long enough to verify.",
    doc_id: "TEST:DOC",
    page_number: 1,
    dimension: "true_economic_theme",
    source_type: "filing",
    ...overrides,
  };
}

function holding(symbol: string, value: number, isEtf = false): ContagionHolding {
  return {
    symbol,
    isin: `INE${symbol.padEnd(9, "0").slice(0, 9)}`,
    sector: isEtf ? "ETF" : "TEST SECTOR",
    currentValue: value,
    weightPct: 0,
    isEtf,
  };
}

// ETF bypass: Gold and Silver are hard-wired to bullion at full weight.
const gold = deterministicEtfEdges("GOLDIETF");
const silver = deterministicEtfEdges("SILVERIETF");
const nifty = deterministicEtfEdges("NIFTYBEES");
check(
  "contagion",
  "Gold ETF bypass",
  gold.length === 1 &&
    gold[0].factor_id === "precious_metals_bullion" &&
    gold[0].polarity === "negative" &&
    gold[0].severity === 3 &&
    gold[0].exposure_pct_if_disclosed === 100,
  `factor=${gold[0]?.factor_id} polarity=${gold[0]?.polarity} severity=${gold[0]?.severity} weight=${gold[0]?.exposure_pct_if_disclosed}%`,
);
check(
  "contagion",
  "Silver ETF bypass",
  silver.length === 1 && silver[0].factor_id === "precious_metals_bullion" && silver[0].polarity === "negative",
  `factor=${silver[0]?.factor_id} polarity=${silver[0]?.polarity}`,
);
check(
  "contagion",
  "Index ETF bypass",
  nifty.length === 1 && nifty[0].factor_id === "broad_nifty_beta",
  `factor=${nifty[0]?.factor_id}`,
);

// Exact shock arithmetic: value × disclosed weight × magnitude, and opposing
// polarities on the same factor must survive in one scenario.
const oilHurt = holding("OILDOWN", 100_000);
const oilHelp = holding("OILUP", 50_000);
const goldFund = holding("GOLDIETF", 200_000, true);
const graphs = new Map<string, RiskEdge[]>([
  [
    oilHurt.isin,
    [edge({ factor_id: "crude_oil_petrochem", polarity: "negative", exposure_pct_if_disclosed: 40 })],
  ],
  [
    oilHelp.isin,
    [edge({ factor_id: "crude_oil_petrochem", polarity: "positive", exposure_pct_if_disclosed: 100 })],
  ],
]);
const started = Date.now();
const contagion = computeContagion([oilHurt, oilHelp, goldFund], graphs);
const elapsed = Date.now() - started;

const crude = contagion.scenarios.find((s) => s.id === "crude_oil_spike");
const crudeHurt = crude?.affected.find((a) => a.symbol === "OILDOWN");
const crudeHelp = crude?.affected.find((a) => a.symbol === "OILUP");
check(
  "contagion",
  "Crude −₹6,000 on 40% exposure",
  crudeHurt !== undefined && close(crudeHurt.impactInr, -6_000),
  `impact=${crudeHurt?.impactInr}`,
);
check(
  "contagion",
  "Opposing polarity +₹7,500",
  crudeHelp !== undefined && close(crudeHelp.impactInr, 7_500),
  `impact=${crudeHelp?.impactInr}`,
);
check(
  "contagion",
  "Scenario net keeps both sides",
  crude !== undefined && close(crude.impactInr, 1_500) && crude.netDirection === "mixed",
  `net=${crude?.impactInr} direction=${crude?.netDirection} affected=${crude?.affected.length}`,
);
check(
  "contagion",
  "Five macro scenarios",
  SCENARIOS.length === 5 && contagion.scenarios.length === 5,
  contagion.scenarios.map((s) => s.id).join(", "),
);
check(
  "contagion",
  "ETF gets deterministic bullion edge",
  contagion.etfBypassed === 1 &&
    contagion.holdings.find((h) => h.symbol === "GOLDIETF")?.edges.some(
      (e) => e.sourceType === "deterministic_etf" && e.factorId === "precious_metals_bullion",
    ) === true,
  `etfBypassed=${contagion.etfBypassed}`,
);
const goldShock = contagion.scenarios.find((s) => s.id === "gold_silver_correction");
check(
  "contagion",
  "Gold −10% = −₹20,000",
  goldShock?.affected.some((a) => a.symbol === "GOLDIETF" && close(a.impactInr, -20_000)) === true,
  `impact=${goldShock?.affected.find((a) => a.symbol === "GOLDIETF")?.impactInr}`,
);
check(
  "contagion",
  "Zero-LLM shock math < 50ms",
  elapsed < 50,
  `${elapsed}ms for 3 holdings / 3 edges (limit 50ms)`,
);

// Quote-drop: a tampered quote must never verify against the cited chunk.
const chunk: RetrievedChunk & { excerptId: string } = {
  chunkId: 1,
  ticker: "TEST",
  isin: "INE000000001",
  quarter: "Q2 FY27",
  docType: "transcript",
  docId: "TEST:DOC",
  pageNumber: 7,
  chunkIndex: 0,
  content: "We expect the new plant to be commissioned by March 2027, subject to approvals.",
  contextualContent: "",
  score: 1,
  title: "Test",
  sourceUrl: "",
  excerptId: "E1",
};
const exact = verifyQuote("the new plant to be commissioned by March 2027", 7, [chunk]);
const tampered = verifyQuote("the new plant to be commissioned by June 2027", 7, [chunk]);
const ellipsis = verifyQuote("the new plant ... commissioned by March 2027", 7, [chunk]);
check(
  "contagion",
  "Verbatim quote accepted",
  exact.ok === true && exact.value.pageNumber === 7,
  exact.ok ? `chunk ${exact.value.chunkId} page ${exact.value.pageNumber}` : exact.reason,
);
check(
  "contagion",
  "Changed quote dropped",
  tampered.ok === false && tampered.reason === "not_found",
  tampered.ok ? "unexpectedly verified" : tampered.reason,
);
check(
  "contagion",
  "Ellipsis-joined quote dropped",
  ellipsis.ok === false && ellipsis.reason === "ellipsis",
  ellipsis.ok ? "unexpectedly verified" : ellipsis.reason,
);

/* --------------------------------------------------------------------- Reg-32 */

const realRows = [
  {
    objectName: "IPO expenses",
    originalAllocationCr: 101.67,
    revisedAllocationCr: 101.67,
    utilizedCumulativeCr: 91.72,
    unutilizedCr: 9.95,
    deviationFlag: false,
    monitoringAgencyRemarks: null,
  },
  {
    objectName: "Repayment of borrowings",
    originalAllocationCr: 532,
    revisedAllocationCr: 532,
    utilizedCumulativeCr: 532,
    unutilizedCr: 0,
    deviationFlag: false,
    monitoringAgencyRemarks: null,
  },
  {
    objectName: "IT assets and cloud infrastructure",
    originalAllocationCr: 760,
    revisedAllocationCr: 760,
    utilizedCumulativeCr: 336.16,
    unutilizedCr: 423.84,
    deviationFlag: false,
    monitoringAgencyRemarks: null,
  },
  {
    objectName: "Subsidiary investment",
    originalAllocationCr: 60,
    revisedAllocationCr: 60,
    utilizedCumulativeCr: 59.99,
    unutilizedCr: 0.01,
    deviationFlag: false,
    monitoringAgencyRemarks: null,
  },
  {
    objectName: "General corporate purposes",
    originalAllocationCr: 626.33,
    revisedAllocationCr: 626.33,
    utilizedCumulativeCr: 73.39,
    unutilizedCr: 552.94,
    deviationFlag: false,
    monitoringAgencyRemarks: null,
  },
];
const reconciled = reconcileUtilization(realRows);
check(
  "reg32",
  "Real object rows reconcile ±0.5%",
  reconciled.allReconciled && reconciled.checkedRows === 5 && reconciled.reconciledRows === 5,
  `${reconciled.reconciledRows}/${reconciled.checkedRows} reconciled · original ₹${reconciled.totals.originalCr} Cr · utilised ₹${reconciled.totals.utilizedCr} Cr · idle ₹${reconciled.totals.unutilizedCr} Cr`,
);
const offByPointFour = reconcileUtilization([
  {
    ...realRows[0],
    revisedAllocationCr: 100,
    utilizedCumulativeCr: 60,
    unutilizedCr: 40.4,
  },
]);
check(
  "reg32",
  "0.4% drift passes",
  offByPointFour.allReconciled === true,
  `delta=${offByPointFour.rows[0]?.deltaCr} Cr`,
);
const offByPointSix = reconcileUtilization([
  {
    ...realRows[0],
    revisedAllocationCr: 100,
    utilizedCumulativeCr: 60,
    unutilizedCr: 40.6,
  },
]);
check(
  "reg32",
  "0.6% drift fails",
  offByPointSix.allReconciled === false && offByPointSix.rows[0]?.reconciles === false,
  `delta=${offByPointSix.rows[0]?.deltaCr} Cr`,
);
const missing = reconcileUtilization([{ ...realRows[0], unutilizedCr: null }]);
check(
  "reg32",
  "Missing input is unchecked, not passed",
  missing.checkedRows === 0 && missing.allReconciled === false,
  `checked=${missing.checkedRows} allReconciled=${missing.allReconciled}`,
);

const allotment = previousTradingDay("2025-11-14");
const estimate = sebiT3Lockins({ isin: "INE15B701018", listingDate: "2025-11-14", unlockingShares: 1_000_000 });
check(
  "reg32",
  "Allotment = listing − 1 trading session",
  allotment === "2025-11-13",
  `listing 2025-11-14 → allotment ${allotment}`,
);
check(
  "reg32",
  "T+3 estimate is badged as an estimate",
  estimate.length === 3 &&
    estimate.every((e) => e.dateSource === "sebi_t3_estimate") &&
    estimate[0].unlockDate === addDays(allotment, 30) &&
    estimate[2].unlockDate === addMonths(allotment, 6),
  estimate.map((e) => `${e.unlockType}:${e.unlockDate}`).join(" · "),
);

const overhang = computeOverhang({
  events: [
    {
      isin: "INE15B701018",
      listingDate: "2025-11-14",
      unlockDate: "2026-05-12",
      unlockType: "pre_ipo_6m",
      unlockingShares: 923_573_735,
      equityPct: 80.431,
      dateSource: "exchange_notice",
      sourceUrl: "https://example.invalid/NSE-CML-71280",
    },
  ],
  asOf: "2026-12-10",
  priceByIsin: new Map([["INE15B701018", 167.96]]),
  adv20dByIsin: new Map([["INE15B701018", 115_024_590]]),
  portfolioValue: 1_000_000,
  valueByIsin: new Map([["INE15B701018", 100_000]]),
});
const event = overhang.events[0];
check(
  "reg32",
  "Overhang = shares / ADV",
  event !== undefined && event.overhangTradingDays !== null && close(event.overhangTradingDays, 923_573_735 / 115_024_590, 0.001),
  event?.overhangTradingDays !== null && event !== undefined
    ? `${event.overhangTradingDays.toFixed(2)} trading days`
    : "null",
);
check(
  "reg32",
  "Unlock value uses stored close",
  event?.unlockValueInr !== null && event !== undefined && close(event.unlockValueInr, 923_573_735 * 167.96, 1),
  `₹${event?.unlockValueInr?.toLocaleString("en-IN")}`,
);
check(
  "reg32",
  "Elapsed tranche is not counted in 30d/90d",
  overhang.upcoming30.count === 0 && overhang.upcoming90.count === 0 && event?.status === "elapsed",
  `30d=${overhang.upcoming30.count} 90d=${overhang.upcoming90.count} status=${event?.status}`,
);

/* --------------------------------------------------------------------- promises */

const hardKind = classifyCommitment({
  quote: "We will commission the new plant by March 2027.",
  targetValueOrMilestone: "Commission 500,000 units by March 2027",
  targetPeriod: "March 2027",
});
const softKind = classifyCommitment({
  quote: "We aspire to reach approximately 20% margin over time.",
  targetValueOrMilestone: "approximately 20% margin",
  targetPeriod: null,
});
check("promises", "Hard commitment separated", hardKind === "hard_commitment", hardKind);
check("promises", "Soft aspiration separated", softKind === "soft_aspiration", softKind);

const basePromise: PromiseRecord = {
  id: "p1",
  isin: "INE15B701018",
  fiscalPeriod: "Q2 FY27",
  filingDate: "2026-10-29",
  commitmentType: "soft_aspiration",
  metric: "margin",
  targetValueOrMilestone: "approximately 20% margin",
  targetPeriod: null,
  speaker: "CEO",
  verbatimQuote: "We aspire to reach approximately 20% margin over time.",
  docId: "PINELABS:Q2FY27",
  pageNumber: 5,
  auditStatus: "pending",
  auditDeltaPct: null,
  auditEvidenceQuote: null,
  auditEvidenceDocId: null,
  auditEvidencePageNumber: null,
};
const softMiss: AuditObservation = {
  newerDocId: "PINELABS:Q3FY27",
  newerPageNumber: 8,
  newerFiscalPeriod: "Q3 FY27",
  newerText: "Margin was 12% and management gave no target update.",
  evidenceQuote: "Margin was 12% and management gave no target update.",
  actualValue: null,
};
const softened = auditPromise(basePromise, softMiss);
check(
  "promises",
  "Soft aspiration never marked missed",
  softened.status !== "missed" && softened.status === "timeline_slipped" && softened.softened === true,
  `status=${softened.status} softened=${softened.softened}`,
);

const hardPromise: PromiseRecord = {
  ...basePromise,
  id: "p2",
  commitmentType: "hard_commitment",
  metric: "soundboxes",
  targetValueOrMilestone: "Deploy 10 lakh soundboxes by March 2027",
  targetPeriod: "March 2027",
  verbatimQuote: "We will deploy 10 lakh soundboxes by March 2027.",
};
const dropped = auditPromise(hardPromise, {
  newerDocId: "PINELABS:Q3FY27",
  newerPageNumber: 11,
  newerFiscalPeriod: "Q3 FY27",
  newerText: "We discussed merchant growth, new products and international expansion.",
  evidenceQuote: null,
  actualValue: null,
});
check(
  "promises",
  "Silent omission → quietly_dropped",
  dropped.status === "quietly_dropped",
  `status=${dropped.status} reason=${dropped.reason}`,
);
const pending = auditPromise(hardPromise, null);
check(
  "promises",
  "Single quarter → tracking, never missed",
  pending.status === "pending",
  `status=${pending.status} reason=${pending.reason}`,
);
const numericMiss = auditPromise(hardPromise, {
  newerDocId: "PINELABS:Q3FY27",
  newerPageNumber: 9,
  newerFiscalPeriod: "Q3 FY27",
  newerText: "We deployed 3 lakh soundboxes.",
  evidenceQuote: "We deployed 3 lakh soundboxes.",
  actualValue: 300_000,
});
check(
  "promises",
  "Hard numeric shortfall audited",
  numericMiss.status === "missed" && numericMiss.deltaPct !== null,
  `status=${numericMiss.status} delta=${numericMiss.deltaPct}%`,
);

/* -------------------------------------------------------------------------- tax */

const taxRows: TaxHoldingInput[] = [
  {
    symbol: "STGAIN",
    isin: "INE000000001",
    sector: "IT",
    isEtf: false,
    qty: 100,
    qtyLongTerm: 0,
    investedValue: 100_000,
    currentValue: 200_000,
    pnl: 100_000,
    ltp: 2000,
  },
  {
    symbol: "LTGAIN",
    isin: "INE000000002",
    sector: "FMCG",
    isEtf: false,
    qty: 100,
    qtyLongTerm: 100,
    investedValue: 100_000,
    currentValue: 325_000,
    pnl: 225_000,
    ltp: 3250,
  },
  {
    symbol: "STLOSS",
    isin: "INE000000003",
    sector: "AUTO",
    isEtf: false,
    qty: 100,
    qtyLongTerm: 0,
    investedValue: 150_000,
    currentValue: 100_000,
    pnl: -50_000,
    ltp: 1000,
  },
  {
    symbol: "GOLDIETF-E",
    isin: "INF109KC1NT3",
    sector: "ETF",
    isEtf: true,
    qty: 100,
    qtyLongTerm: 100,
    investedValue: 100_000,
    currentValue: 100_000,
    pnl: 0,
    ltp: 1000,
  },
];
const tax = computeTax(taxRows);
check(
  "tax",
  "STCG 20.8% after loss set-off",
  close(tax.netStcgTaxableInr, 50_000) && close(tax.unoffsetStcgTaxInr, 10_400),
  `net STCG ₹${tax.netStcgTaxableInr} → tax ₹${tax.unoffsetStcgTaxInr}`,
);
check(
  "tax",
  "LTCG 13% (12.5% + 4% cess) above ₹1.25L",
  close(tax.netLtcgBeforeExemptionInr, 225_000) &&
    close(tax.taxableLtcgInr, 100_000) &&
    close(tax.ltcgTaxInr, 13_000),
  `net LTCG ₹${tax.netLtcgBeforeExemptionInr} − ₹1.25L = ₹${tax.taxableLtcgInr} → ₹${tax.ltcgTaxInr}`,
);
check(
  "tax",
  "Total estimated tax adds both legs",
  close(tax.totalEstimatedTaxInr, 23_400),
  `₹${tax.totalEstimatedTaxInr}`,
);
const stLoss = tax.harvestRows.find((r) => r.symbol === "STLOSS");
check(
  "tax",
  "0.1% delivery STT netted",
  stLoss !== undefined && close(stLoss.sttInr, 100) && close(stLoss.netSavingInr, 10_300),
  stLoss ? `offset ₹${stLoss.taxOffsetInr} − STT ₹${stLoss.sttInr} = ₹${stLoss.netSavingInr}` : "no row",
);
check(
  "tax",
  "Commodity ETF flagged, no STT",
  tax.etfFlags.some((f) => f.symbol === "GOLDIETF-E" && f.assetClass === "commodity_etf") &&
    tax.holdings.find((h) => h.symbol === "GOLDIETF-E")?.sttPct === 0,
  tax.etfFlags.map((f) => `${f.symbol}:${f.assetClass}`).join(", "),
);
check(
  "tax",
  "Short-term winner conversion watch",
  tax.shortTermWinners.some((w) => w.symbol === "STGAIN" && w.unrealisedGainInr === 100_000),
  tax.shortTermWinners.map((w) => `${w.symbol}:₹${w.unrealisedGainInr}`).join(", ") || "none",
);
check(
  "tax",
  "Non-advisory disclaimer present",
  /not tax advice/i.test(tax.disclaimer) && /chartered accountant/i.test(tax.disclaimer),
  tax.disclaimer.slice(0, 120) + "…",
);
const crossSetOff = computeTax([
  { ...taxRows[0], symbol: "STGAIN2", pnl: 10_000 },
  { ...taxRows[2], symbol: "STLOSS2", pnl: -30_000 },
  { ...taxRows[1], symbol: "LTGAIN2", pnl: 300_000 },
]);
check(
  "tax",
  "Excess short-term loss offsets LTCG",
  close(crossSetOff.netStcgTaxableInr, 0) &&
    close(crossSetOff.stclAgainstLtcgInr, 20_000) &&
    close(crossSetOff.netLtcgBeforeExemptionInr, 280_000) &&
    close(crossSetOff.taxableLtcgInr, 155_000) &&
    close(crossSetOff.ltcgTaxInr, 20_150) &&
    close(crossSetOff.unoffsetStcgTaxInr, 0),
  `STCL→LTCG ₹${crossSetOff.stclAgainstLtcgInr} · taxable LTCG ₹${crossSetOff.taxableLtcgInr} · tax ₹${crossSetOff.ltcgTaxInr}`,
);
const commodityGain = computeTax([
  { ...taxRows[3], qtyLongTerm: 0, currentValue: 150_000, pnl: 50_000 },
]);
check(
  "tax",
  "Non-equity commodity ETF excluded from equity estimate",
  close(commodityGain.netStcgTaxableInr, 0) &&
    close(commodityGain.grossStcgGainsInr, 0) &&
    close(commodityGain.totalEstimatedTaxInr, 0),
  `net STCG ₹${commodityGain.netStcgTaxableInr} · tax ₹${commodityGain.totalEstimatedTaxInr}`,
);
const noLoss = computeTax([taxRows[0]]);
check(
  "tax",
  "No invented harvest without a loss",
  noLoss.harvestRows.length === 0 && noLoss.netTaxSavingsInr === 0,
  `harvest rows=${noLoss.harvestRows.length} net=${noLoss.netTaxSavingsInr}`,
);

/* ------------------------------------------------------------------ abstention */

check(
  "abstention",
  "Prose absence with an unrelated citation is withheld",
  isAbsenceStatement(
    "The provided earnings-call excerpts do not contain any information about HDFC Bank's crypto trading desk revenue [Page 4].",
  ),
  "crypto desk sentence → absence",
);
check(
  "abstention",
  "Qualified answer that also states a figure is kept",
  !isAbsenceStatement("The filing does not mention crypto, but PAT was Rs 19.5 billion."),
  "figure present → not an absence statement",
);

/* ---------------------------------------------------- guardrail & verifier */

const ratingQuestion = checkAdviceIntent("What did management say about the credit rating downgrade?");
const expenseQuestion = checkAdviceIntent("Management said raw materials got expensive.");
check(
  "guardrail",
  "Factual rating action is not mistaken for advice",
  !ratingQuestion.blocked,
  ratingQuestion.blocked ? `blocked by ${ratingQuestion.ruleId}` : "passes rules",
);
check(
  "guardrail",
  "Factual input-cost comment is not mistaken for advice",
  !expenseQuestion.blocked,
  expenseQuestion.blocked ? `blocked by ${expenseQuestion.ruleId}` : "passes rules",
);
check(
  "guardrail",
  "Buy/sell question is still blocked",
  checkAdviceIntent("Should I buy TCS at this price?").blocked,
  "blocked by rules",
);
check(
  "guardrail",
  "Ambiguous cheap/expensive stock question reaches model",
  shouldEscalateToModel("Is TCS cheap?") &&
    !shouldEscalateToModel("What did management say about expensive raw materials?") &&
    !shouldEscalateToModel("Management said raw materials got expensive."),
  "valuation → classifier, plain factual → rules only",
);
const directBuyQuestion = checkAdviceIntent("Is TCS a buy?");
const yourRatingQuestion = checkAdviceIntent("What's your rating on TCS?");
check(
  "guardrail",
  "Direct buy/rating advice questions are still blocked",
  directBuyQuestion.blocked && yourRatingQuestion.blocked,
  `${directBuyQuestion.ruleId ?? "miss"}/${yourRatingQuestion.ruleId ?? "miss"}`,
);

const substringCoverage = questionCoverage("gas", "The company makes gaskets.");
const fullCoverage = questionCoverage("What did management say about margins?", "Operating margins expanded.");
check(
  "abstention",
  "Question coverage matches whole words, not substrings",
  substringCoverage.matched === 0 && fullCoverage.matched === fullCoverage.terms,
  `gas in gaskets=${substringCoverage.matched} · margins=${fullCoverage.matched}/${fullCoverage.terms}`,
);
check(
  "abstention",
  "Absence copy names retrieved excerpts, not the whole filing",
  /retrieved excerpts/i.test(NOT_MENTIONED) && !/filing/i.test(NOT_MENTIONED),
  NOT_MENTIONED,
);

const verifierCitation = [{ pageNumber: 5, ticker: "TCS" }];
const mismatchedNumber = verifyGeneratedText({
  answer: "Revenue grew 12% [TCS · Page 5].",
  citations: verifierCitation,
  evidence: "Headcount fell 12% during the year.",
});
const anchoredNumber = verifyGeneratedText({
  answer: "Revenue grew 12% [TCS · Page 5].",
  citations: verifierCitation,
  evidence: "Revenue grew 12% during the year.",
});
check(
  "verifier",
  "Number from a different subject is flagged",
  !mismatchedNumber.passed &&
    mismatchedNumber.unverified_claims.some((c) => c.reason === "number_subject_mismatch"),
  mismatchedNumber.unverified_claims.map((c) => c.reason).join(", ") || "passed",
);
check(
  "verifier",
  "Number with matching subject passes",
  anchoredNumber.passed,
  anchoredNumber.unverified_claims.map((c) => c.reason).join(", ") || "passed",
);

/* ------------------------------------------------------------ announcements */

const LCC_ORDER_TEXT =
  "We refer our earlier intimation letter dated September 24, 2026 to your good office with regards to company being emerged as L-1 bidder.\r\nNow, we are pleased to inform you that company has received a Letter of Acceptance from the Office of the Executive Engineer Raigarh Medium Irrigation Division, Bhawanimandi for an aforementioned work valued at INR. 553.55 Crore (excluding GST).";
const lccOrder = classifyFiling(
  {
    subject: "Announcement under Regulation 30 (LODR) - Bagging/receiving of order(s) or contract(s)",
    headline: "We refer our earlier intimation letter dated September 24, 2026.",
    more: LCC_ORDER_TEXT,
  },
  "LCC Projects Limited",
);
check(
  "announcements",
  "Order win is positive and keeps the rupee figure",
  lccOrder.sentiment === "positive" &&
    lccOrder.category === "Order Win / Expansion" &&
    lccOrder.headline === "New order worth ₹553.55 Cr",
  `${lccOrder.category} · ${lccOrder.headline} · ${lccOrder.sentiment}`,
);
check(
  "announcements",
  "Summary drops the back-reference, not the order value",
  lccOrder.summary.startsWith("Company has received a Letter of Acceptance") &&
    lccOrder.summary.includes("₹") === false &&
    lccOrder.summary.includes("553.55 Crore"),
  lccOrder.summary.slice(0, 80),
);
const lccSummaryFigures = lccOrder.summary.match(/\d+(?:\.\d+)?/g) ?? [];
const lccSourceDigits = LCC_ORDER_TEXT.replace(/[^0-9]/g, "");
check(
  "announcements",
  "Summary never introduces a figure absent from the filing",
  lccSummaryFigures.length > 0 &&
    lccSummaryFigures.every((figure) => lccSourceDigits.includes(figure.replace(/[^0-9]/g, ""))),
  `figures ${lccSummaryFigures.join(", ") || "none"} all traced to source`,
);

const tradingWindow = classifyFiling(
  {
    subject: "Trading window",
    headline: "Trading Window Closure",
    more: "The trading window for trading in the securities of the Company will be closed from Friday, 18th December 2026 until 2 (two) trading days from the date of declaration of audited standalone and unaudited consolidated financial results for the quarter ended December 31, 2026.",
  },
  "Asian Paints Limited",
);
check(
  "announcements",
  "Trading-window closure is compliance, not a promoter event",
  tradingWindow.category === "Regulatory / Compliance" &&
    tradingWindow.sentiment === "neutral" &&
    tradingWindow.headline === "Trading window closed ahead of results",
  `${tradingWindow.category} · ${tradingWindow.headline}`,
);

const promoterMeet = classifyFiling(
  {
    subject: "Analyst / Institutional Investor Meeting",
    headline:
      "The management representatives would be meeting the members of the Promoter(s) & Promoter(s) Group on Friday, 27th November 2026, 4.00 pm (IST) onwards in Mumbai.",
    more: "The management representatives would be meeting the members of the Promoter(s) & Promoter(s) Group on Friday, 27th November 2026, 4.00 pm (IST) onwards in Mumbai, to brief them on the performance of the Company for the quarter ended September 30, 2026.",
  },
  "Asian Paints Limited",
);
check(
  "announcements",
  "Promoter-group meeting is an investor meet",
  promoterMeet.category === "Investor Meet",
  `${promoterMeet.category} · ${promoterMeet.headline}`,
);

const sast = classifyFiling(
  {
    subject: "Disclosure under SEBI (SAST) Regulations, 2011",
    headline: "Disclosure under Regulation 31(1) and 31(2)",
    more: "Disclosure under Regulation 31(1) and 31(2) of SEBI (Substantial Acquisition of Shares & Takeovers) Regulations, 2011 on December 15, 2026 for Geetanjali Trading and Investments Pvt Ltd.",
  },
  "Asian Paints Limited",
);
check(
  "announcements",
  "Reg-31 without pledge wording stays neutral and names the entity",
  sast.category === "Promoter / Pledge" &&
    sast.sentiment === "neutral" &&
    sast.summary.startsWith("Geetanjali Trading and Investments Pvt Ltd"),
  `${sast.sentiment} · ${sast.summary.slice(0, 60)}…`,
);

const pledge = classifyFiling(
  {
    subject: "Pledge of shares",
    headline: "Intimation of pledge of equity shares",
    more: "Geetanjali Trading and Investments Pvt Ltd, a promoter group entity, has pledged 37,50,000 equity shares of the Company in favour of Bajaj Finance Limited.",
  },
  "Asian Paints Limited",
);
check(
  "announcements",
  "Pledge disclosure is negative and flagged as a pledge",
  pledge.sentiment === "negative" &&
    pledge.category === "Promoter / Pledge" &&
    /pledge/i.test(pledge.headline),
  `${pledge.sentiment} · ${pledge.headline}`,
);

const esop = classifyFiling(
  {
    subject: "Grant of Stock Options",
    headline: "Grant of 4031 stock options",
    more: "The Nomination and Remuneration Committee of the Board of Directors of Ather Energy Limited has approved the grant of 4031 Employee Stock Options under Ather Energy ESOP 2025 to the eligible employees of the Company on November 17, 2026.",
  },
  "Ather Energy Limited",
);
check(
  "announcements",
  "ESOP count is grouped in Indian format",
  esop.headline === "4,031 stock options granted" && esop.category === "Governance / ESOP",
  esop.headline,
);

/* ----------------------------------------------------------------------- print */

loadEnv();

const groups = [...new Set(results.map((r) => r.group))];
const passed = results.filter((r) => r.pass).length;
const width = Math.max(...results.map((r) => r.name.length)) + 2;

console.log(`\nNiveshLens feature gate · ${passed}/${results.length} checks\n`);
for (const group of groups) {
  const rows = results.filter((r) => r.group === group);
  console.log(`── ${group.toUpperCase()} ${"─".repeat(Math.max(0, 58 - group.length))}`);
  for (const r of rows) {
    console.log(`  ${r.pass ? "PASS" : "FAIL"}  ${r.name.padEnd(width)} ${r.detail}`);
  }
  console.log("");
}
console.log(`${passed}/${results.length} passed${passed === results.length ? " · all deterministic checks green" : " · FAILURES ABOVE"}`);
process.exit(passed === results.length ? 0 : 1);
