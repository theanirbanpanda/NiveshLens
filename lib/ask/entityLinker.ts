import type { IntelSummary } from "../stockIntel";
import { MATCH_STOPWORDS, SECTOR_GROUPS, SECTOR_SYNONYMS, normalizeQuestion } from "./lexicon";
import type { PortfolioHolding } from "./types";

export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = temp;
    }
  }
  return dp[b.length];
}

export function matchTokens(q: string): string[] {
  const spaced = q.replace(/[^a-z0-9&]+/g, " ").trim();
  return [
    ...new Set(
      spaced
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !MATCH_STOPWORDS.has(t)),
    ),
  ];
}

function compactSymbol(symbol: string): string {
  return symbol.toLowerCase().replace(/[^a-z0-9&]+/g, "");
}

/**
 * Layman-friendly holding resolution. Matches tickers, prefixes ("ather" ->
 * ATHERENERG, "lcc" -> LCCPROJECT), suffixes, small typos and cached company
 * names, returning every distinct holding named in the question.
 */
export function findHoldingsInQuestion(
  qRaw: string,
  holdings: PortfolioHolding[],
  intel?: Map<string, IntelSummary>,
): PortfolioHolding[] {
  const q = qRaw.toLowerCase();
  const tokens = matchTokens(q);
  const compact = q.replace(/[^a-z0-9]+/g, "");
  const bestBySymbol = new Map<string, number>();

  const bump = (symbol: string, score: number) => {
    bestBySymbol.set(symbol, Math.max(bestBySymbol.get(symbol) ?? 0, score));
  };

  for (const token of tokens) {
    let best: { symbol: string; score: number } | null = null;
    for (const h of holdings) {
      const sym = compactSymbol(h.symbol);
      if (!sym) continue;
      let score = 0;
      if (token === sym) score = 120;
      else if (sym.startsWith(token)) score = 60 + Math.min(token.length, 12);
      else if (token.length >= 4 && sym.endsWith(token)) score = 45;
      else if (token.length >= 4 && Math.abs(token.length - sym.length) <= 3) {
        const distance = editDistance(token, sym);
        if (distance <= (token.length >= 7 ? 2 : 1)) score = 35;
      }

      if (score < 80 && intel) {
        const company = intel
          .get(h.symbol.toUpperCase())
          ?.company?.toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .trim();
        if (company) {
          const words = company.split(/\s+/).filter((w) => w.length >= 2);
          if (words.includes(token)) score = Math.max(score, 90);
          else if (words.some((w) => w.startsWith(token) && token.length >= 3)) score = Math.max(score, 50);
          else if (token.length >= 4 && words.some((w) => editDistance(w, token) <= 1)) score = Math.max(score, 40);
        }
      }

      if (score > 0 && (!best || score > best.score)) best = { symbol: h.symbol, score };
    }
    if (best) bump(best.symbol, best.score);
  }

  for (const h of holdings) {
    const sym = compactSymbol(h.symbol);
    if (sym.length >= 4 && compact.includes(sym)) bump(h.symbol, 110);
  }

  return [...bestBySymbol.entries()]
    .map(([symbol, score]) => ({
      holding: holdings.find((h) => h.symbol === symbol) as PortfolioHolding,
      score,
    }))
    .filter((x) => Boolean(x.holding))
    .sort((a, b) => b.score - a.score || b.holding.currentValue - a.holding.currentValue)
    .map((x) => x.holding);
}

/** Finds the best single holding named in a free-form question. */
export function findHoldingInQuestion(
  qRaw: string,
  holdings: PortfolioHolding[],
  intel?: Map<string, IntelSummary>,
): PortfolioHolding | null {
  return findHoldingsInQuestion(qRaw, holdings, intel)[0] ?? null;
}

function containsPhrase(q: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`).test(q);
}

function sectorMatches(q: string, sector: string): number {
  const normalized = normalizeQuestion(sector).replace(/&/g, " and ");
  let best = 0;
  const candidates = [normalized, ...(SECTOR_SYNONYMS[sector.toUpperCase()] ?? [])];
  for (const raw of candidates) {
    const phrase = normalizeQuestion(raw);
    if (!phrase) continue;
    if (!containsPhrase(q, phrase)) continue;
    const score = phrase.includes(" ") ? 100 : phrase.length >= 4 ? 25 : 5;
    if (score > best) best = score;
  }
  const words = normalized.split(/\s+/).filter((w) => w.length >= 5);
  for (const word of words) {
    if (containsPhrase(q, word) && 15 > best) best = 15;
  }
  return best;
}

/**
 * Finds the sector(s) the user named. Returns sectors present in the holdings
 * first; known aliases that are not held still return their canonical name so
 * the executor can say "0% exposure" instead of falling into a generic reply.
 */
export function findSectorsInQuestion(qRaw: string, holdings: PortfolioHolding[]): string[] {
  const q = normalizeQuestion(qRaw);
  const heldSectors = [
    ...new Set(holdings.filter((h) => !h.isEtf).map((h) => h.sector || "Unclassified")),
  ];

  // "IT" is a two-letter word that also appears as a pronoun; only treat it as
  // the software/IT sector in an explicit sector context.
  const softwareHeld = heldSectors.find((s) => s.toUpperCase() === "SOFTWARE SERVICES");
  if (
    /\b(?:it|tech|software)\s+(?:sector|exposure|stocks?|holdings?|services?|allocation)\b|\b(?:in|to|on|about)\s+it\b|\bit\s+(?:sector|portion|part)\b/.test(
      q,
    )
  ) {
    return [softwareHeld ?? "SOFTWARE SERVICES"];
  }

  // Layman sector groups, e.g. "auto" covers AUTOMOBILE + AUTO ANCILLARY.
  const hasAncillary = /\bancillary\b|\bauto parts?\b|\bauto components?\b/.test(q);
  for (const group of SECTOR_GROUPS) {
    if (!group.re.test(q)) continue;
    if (group.id === "auto" && hasAncillary) continue;
    const present = group.sectors.filter((s) => heldSectors.some((h) => h.toUpperCase() === s));
    if (present.length > 0) return present;
  }

  let best: { sector: string; score: number } | null = null;
  for (const sector of heldSectors) {
    const score = sectorMatches(q, sector);
    if (score > 0 && (!best || score > best.score)) best = { sector, score };
  }
  if (best) return [best.sector];

  // Not held: still recognise a known sector alias so we can answer 0%.
  for (const key of Object.keys(SECTOR_SYNONYMS)) {
    if (key === "ETF") continue;
    const score = sectorMatches(q, key);
    if (score > 0 && (!best || score > best.score)) best = { sector: key, score };
  }
  return best ? [best.sector] : [];
}

/** Extracts a named stock/sector target from "exposure to X" style questions. */
export function questionTargetName(qRaw: string): string | null {
  const q = normalizeQuestion(qRaw);
  const patterns: RegExp[] = [
    /\b(?:exposure to|position in|holding in|invested in|how much (?:do i have|have i got|is) in|what (?:percent|percentage) (?:is|of my portfolio is)|weight of|invested in|do i (?:own|hold|have)|do i have any|am i holding)\s+([a-z0-9&.\- ]{2,40})/,
    /\b(?:is|does)\s+([a-z0-9&.\- ]{2,40})\s+(?:in|part of) (?:my|the) portfolio\b/,
    /\bhow much\s+([a-z0-9&.\- ]{2,40})\s+do i (?:own|hold|have)\b/,
  ];
  let target = "";
  for (const re of patterns) {
    const m = q.match(re);
    if (m) {
      target = m[1];
      break;
    }
  }
  if (!target) return null;
  target = target
    .replace(/[?.!].*$/, "")
    .replace(/\b(in|of|my|the|portfolio|uploaded|holdings?|stock|share|shares|company|a|an|any|currently|now)\b/g, " ")
    .replace(/\b(do i|own|hold|have|is|part)\b/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^\W+|\W+$/g, "")
    .trim();
  const GENERIC_TARGETS = new Set([
    "money", "cash", "total", "value", "worth", "invested", "investment", "amount",
    "profit", "loss", "gains", "gain", "return", "returns", "pnl", "p&l", "portfolio",
    "holding", "holdings", "stock", "stocks", "shares", "share", "equity", "etf", "etfs",
    "assets", "wealth", "capital", "funds", "cost", "price", "everything", "anything",
  ]);
  if (!target || GENERIC_TARGETS.has(target.toLowerCase()) || ["etf", "etfs", "portfolio", "market", "stocks", "holding"].includes(target.toLowerCase())) {
    return null;
  }
  return target.toUpperCase();
}
