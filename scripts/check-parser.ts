import fs from "node:fs";
import { parseZerodhaFile } from "../lib/parser";
import { computeHoldings, computeRisk, reconcile } from "../lib/riskEngine";

const buf = fs.readFileSync("fixtures/zerodha-holdings.xlsx");
const portfolio = parseZerodhaFile(buf);
const risk = reconcile(computeRisk(portfolio.holdings, { unindexedSymbols: ["ADROITIND"] }), portfolio.meta.brokerSummary);

console.log("sheet:", portfolio.meta.sheetName, "rows:", portfolio.meta.rowCount);
console.log("warnings:", portfolio.meta.warnings);
console.log("broker summary:", portfolio.meta.brokerSummary);
console.log("totals:", risk.totals);
console.log("reconciliation:", risk.reconciliation);
console.log("concentration:", risk.concentration);
console.log("sectors:", risk.sectors.map((s) => `${s.sector} ${s.weightPct}%`).join(" | "));
console.log("stress:", risk.stress15Pct.topSectors.map((s) => s.sentence));
console.log("flags:", risk.flags);
console.log("holdings:", computeHoldings(portfolio.holdings).length);
