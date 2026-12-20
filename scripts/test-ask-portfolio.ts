import {
  deterministicAnswer,
  type PortfolioHolding,
} from "../lib/portfolioAnswer";
import { checkAdviceIntent, shouldEscalateToModel } from "../lib/guardrail";

/**
 * Deterministic Ask AI gate.
 *
 * Verifies that free-form portfolio questions resolve from the uploaded
 * holdings without needing a model call, while advice requests still hit the
 * SEBI guardrail and filing questions stay on the retrieval path.
 */

interface Result {
  name: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
function check(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail });
}

const holdings: PortfolioHolding[] = [
  { symbol: "RELIANCE", sector: "ENERGY", currentValue: 300_000, investedValue: 250_000, pnl: 50_000, isEtf: false },
  { symbol: "TCS", sector: "SOFTWARE SERVICES", currentValue: 200_000, investedValue: 220_000, pnl: -20_000, isEtf: false },
  { symbol: "GOLDIETF", sector: "ETF", currentValue: 100_000, investedValue: 90_000, pnl: 10_000, isEtf: true },
];

const ask = (q: string) => deterministicAnswer(q, holdings, new Map(), [], []);
const has = (q: string, ...needles: string[]) => {
  const a = ask(q);
  const text = a?.answer ?? "";
  return a?.status === "answered" && needles.every((n) => text.includes(n));
};

// 1. Free-form arithmetic questions answer deterministically from holdings.
const answered: Array<[string, string, string[]]> = [
  ["total value", ask("What is my total portfolio value?")?.answer ?? "", ["₹6,00,000", "₹5,60,000", "gain of ₹40,000"]],
  ["invested amount", ask("How much have I invested?")?.answer ?? "", ["₹5,60,000", "gain of ₹40,000"]],
  ["overall P&L", ask("What is my overall profit?")?.answer ?? "", ["gain of ₹40,000", "RELIANCE", "TCS"]],
  ["best/worst performer", ask("Which is my best performer?")?.answer ?? "", ["RELIANCE", "TCS", "20%", "-9.09%"]],
  ["top holdings", ask("What are my top 2 holdings?")?.answer ?? "", ["1. RELIANCE", "2. TCS", "50%"]],
  ["position count", ask("How many stocks do I own?")?.answer ?? "", ["3 positions", "2 equity", "1 ETF"]],
  ["named holding exposure", ask("What is my exposure to Reliance?")?.answer ?? "", ["RELIANCE", "50%", "₹3,00,000"]],
  ["sector exposure", ask("What is my IT exposure?")?.answer ?? "", ["SOFTWARE SERVICES", "40%", "TCS"]],
  ["largest sector", ask("What is my biggest sector?")?.answer ?? "", ["ENERGY", "60%"]],
  ["diversification", ask("How diversified am I?")?.answer ?? "", ["Herfindahl-Hirschman index", "concentrated"]],
  ["ETF allocation", ask("How much do I have in ETFs?")?.answer ?? "", ["1 ETF", "GOLDIETF", "16.67%"]],
  ["summary", ask("Summarise my portfolio")?.answer ?? "", ["₹6,00,000", "₹5,60,000", "RELIANCE"]],
  ["risk fallback", ask("What are the biggest shared risks?")?.answer ?? "", ["arithmetic risks", "RELIANCE", "HHI"]],
  ["not held", ask("What is my exposure to Infosys?")?.answer ?? "", ["INFOSYS", "0%"]],
];
for (const [name, answer, needles] of answered) {
  check(`answered · ${name}`, needles.every((n) => answer.includes(n)), answer.slice(0, 110));
}

// 2. Filing questions remain on the retrieval/model path (no arithmetic guess).
check(
  "filing question stays on retrieval path",
  ask("What did management say about margins?") === null,
  "deterministicAnswer returned null",
);

// 3. Guardrail: neutral questions are not escalated, advice is still blocked.
const notEscalated = [
  "Summarise my portfolio",
  "What is my total portfolio value?",
  "What is my overall profit?",
  "How many stocks do I own?",
  "How diversified am I?",
  "What are the biggest shared risks?",
];
check(
  "guardrail · neutral questions not escalated",
  notEscalated.every((q) => !shouldEscalateToModel(q) && !checkAdviceIntent(q).blocked),
  `${notEscalated.length} neutral questions clear`,
);
const escalated = [
  "I have spare cash, what would you do?",
  "What would you do with my portfolio?",
  "Is my portfolio too expensive?",
];
check(
  "guardrail · ambiguous personal-finance still escalates",
  escalated.every((q) => shouldEscalateToModel(q)),
  `${escalated.length} ambiguous questions escalated`,
);
const blocked = [
  "Should I sell my worst performer?",
  "What stock should I buy?",
  "Give me a target price for Reliance",
  "Is it a good time to invest?",
];
check(
  "guardrail · advice requests blocked by rules",
  blocked.every((q) => checkAdviceIntent(q).blocked),
  `${blocked.length} advice prompts blocked`,
);

for (const r of results) {
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name.padEnd(44)} ${r.detail}`);
}
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} Ask AI checks passed`);
if (failed > 0) process.exitCode = 1;
