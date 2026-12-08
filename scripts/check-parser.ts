import fs from "node:fs";
import { parseZerodhaHoldings } from "../lib/parser";
import { computeRisk } from "../lib/riskEngine";

const buf = fs.readFileSync("fixtures/zerodha-holdings.xlsx");
const portfolio = parseZerodhaHoldings(buf);
const risk = computeRisk(portfolio, { unindexedSymbols: ["ADROITIND"] });

console.log("sheet:", portfolio.meta.sheetName, "rows:", portfolio.meta.rowCount);
console.log("warnings:", portfolio.meta.warnings);
console.log("broker summary:", portfolio.meta.brokerSummary);
console.log("totals:", risk.totals);
console.log("reconciliation:", risk.reconciliation);
console.log("concentration:", risk.concentration);
console.log("sectors:", risk.sectors.map((s) => `${s.sector} ${s.weightPct}%`).join(" | "));
console.log("stress worst:", risk.stress15Pct.worstSector, risk.stress15Pct.lossInr, risk.stress15Pct.lossPctOfPortfolio);
console.log("stress all:", risk.stress15Pct.allSectorsLossInr, risk.stress15Pct.allSectorsLossPct);
console.log("flags:", risk.flags);
console.log(
  "sum weights:",
  risk.sectors.reduce((s, x) => s + x.weightPct, 0).toFixed(4),
  "sum values:",
  risk.sectors.reduce((s, x) => s + x.currentValue, 0).toFixed(2),
);
