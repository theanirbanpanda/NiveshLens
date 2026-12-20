import type { IntelSummary } from "../stockIntel";
import type { Evidence, ThemeFacts } from "./types";
import { normalize } from "../verify";

function contentStop(): Set<string> {
  return new Set(
    ("what which who how much many is are was were the a an of in on for to my our we you your i me " +
      "and or but with from by as at be been being this that these those it its they them their there " +
      "did does do say said about any all across portfolio stocks stock holdings holding company companies " +
      "management latest quarter quarterly filing filings transcript call earnings concall presentation " +
      "presentations report reports tell show give list also just only very really please")
      .split(" "),
  );
}

export function contentTerms(text: string): string[] {
  const stop = contentStop();
  return [
    ...new Set(
      normalize(text)
        .replace(/[^a-z0-9% ]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !stop.has(t)),
    ),
  ];
}

export function buildEvidence(
  intel: Map<string, IntelSummary>,
  weights: Map<string, number>,
): Evidence[] {
  const out: Evidence[] = [];
  for (const [ticker, row] of intel) {
    const brief = row.brief;
    if (!brief) continue;
    const company = row.company ?? brief.document.company ?? ticker;
    for (const b of brief.growth.bullets) {
      out.push({
        ticker,
        company,
        pageNumber: b.pageNumber,
        quote: b.quote,
        sourceUrl: b.sourceUrl || brief.document.sourceUrl,
        sourceTitle: b.sourceTitle || brief.document.title,
        headline: b.heading,
        claim: b.claim,
        category: b.category,
        tone: "growth",
      });
    }
    for (const b of brief.risk.bullets) {
      out.push({
        ticker,
        company,
        pageNumber: b.pageNumber,
        quote: b.quote,
        sourceUrl: b.sourceUrl || brief.document.sourceUrl,
        sourceTitle: b.sourceTitle || brief.document.title,
        headline: b.heading,
        claim: b.claim,
        category: b.category,
        tone: "risk",
      });
    }
    const g = brief.growth.guidance ?? brief.risk.guidance;
    if (g) {
      out.push({
        ticker,
        company,
        pageNumber: g.pageNumber,
        quote: g.quote,
        sourceUrl: g.sourceUrl || brief.document.sourceUrl,
        sourceTitle: g.sourceTitle || brief.document.title,
        headline: "Management guidance",
        claim: g.text,
        category: "Guidance",
        tone: "guidance",
      });
    }
  }
  return out.sort((a, b) => (weights.get(b.ticker) ?? 0) - (weights.get(a.ticker) ?? 0));
}

export function aggregateThemes(
  holdings: Array<{ symbol: string; currentValue: number }>,
  evidence: Evidence[],
): ThemeFacts[] {
  const total = holdings.reduce((s, h) => s + h.currentValue, 0);
  const byCategory = new Map<string, Evidence[]>();
  for (const e of evidence.filter((x) => x.tone === "risk")) {
    const key = e.category ?? "Other";
    const list = byCategory.get(key) ?? [];
    if (!list.some((x) => x.ticker === e.ticker)) list.push(e);
    byCategory.set(key, list);
  }
  return [...byCategory.entries()]
    .map(([label, stocks]) => {
      const tickers = stocks.map((s) => s.ticker);
      const exposureInr = holdings
        .filter((h) => tickers.includes(h.symbol.toUpperCase()))
        .reduce((s, h) => s + h.currentValue, 0);
      return {
        label,
        exposureInr,
        exposurePct: total > 0 ? Math.round((exposureInr / total) * 10000) / 100 : 0,
        stockCount: tickers.length,
        tickers,
        stocks,
      };
    })
    .sort((a, b) => b.exposureInr - a.exposureInr || b.stockCount - a.stockCount);
}
