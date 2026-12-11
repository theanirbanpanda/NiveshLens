import { z } from "zod";
import { query } from "./db";
import {
  MACRO_FACTORS,
  etfRuleFor,
  factorLabel,
  isMacroFactor,
  type MacroFactorId,
} from "./dependencyTaxonomy";

/**
 * Citation-locked dependency edges.
 *
 * The only way an edge reaches Postgres is a verbatim substring match against a
 * stored filing chunk. The model never writes a page number that we trust: the
 * excerpt id it cites resolves to a chunk, and the chunk's own doc id and page
 * are written instead.
 */

export const EDGE_DIMENSIONS = [
  "true_economic_theme",
  "revenue_geography",
  "input_commodity",
  "customer_concentration",
  "end_user_industry",
  "regulatory_hook",
] as const;

export type EdgeDimension = (typeof EDGE_DIMENSIONS)[number];

export type Polarity = "positive" | "negative" | "mixed";

export interface RiskEdge {
  factor_id: MacroFactorId;
  polarity: Polarity;
  /** Management's own quantified mix, 0..100, when the filing states it. */
  exposure_pct_if_disclosed: number | null;
  severity: 1 | 2 | 3;
  verbatim_quote: string;
  doc_id: string;
  page_number: number;
  dimension: EdgeDimension;
  source_type: "filing" | "deterministic_etf";
}

export interface VerifiedGraph {
  isin: string;
  fiscal_period: string;
  source_doc_id: string;
  edges: RiskEdge[];
  verified_edge_count: number;
  dropped_edge_count: number;
}

export interface ChunkRef {
  excerptId: string;
  chunkId: number;
  docId: string;
  pageNumber: number;
  content: string;
}

/** Whitespace/markdown-insensitive form used only for the substring check. */
export function normalizeForMatch(text: string): string {
  return text
    .replace(/[\u00a0\u200b-\u200d\ufeff]/g, "")
    .replace(/[*_#>`]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * A quote must be a contiguous run of the source after whitespace and markdown
 * decoration are normalised. This is stricter than a token overlap and is the
 * same rule the answer verifier uses.
 */
export function quoteExists(quote: string, content: string): boolean {
  const q = normalizeForMatch(quote);
  if (q.length < 24) return false;
  return normalizeForMatch(content).includes(q);
}

const ATTRIBUTION =
  /\b(we|our|us|i|management|company|board|promoter|md|ceo|cfo|expect|expects|guidance|believe|believes|saw|see|target|aim|plan|commission|capacity|order book|revenue|margin|export|import|customer|supplier|input|cost|price|policy|regulation)\b/i;

/**
 * Boilerplate risk-factor language is rejected unless the quote carries a
 * number, a first-person attribution, or a named management commitment.
 */
export function hasMaterialAttribution(quote: string): boolean {
  return /\d/.test(quote) || ATTRIBUTION.test(quote);
}

/**
 * Exposure is accepted only when the quote states an actual mix. A growth rate
 * ("revenue grew 11.4%") is not an exposure, and treating it as one would
 * silently overstate a shock. Anything else is stored as null, which the UI
 * renders as "full position, mix not disclosed".
 */
const MIX_DISCLOSURE =
  /(\d+(?:\.\d+)?\s*%\s*(?:of|from|comes from|is from|contributed|contribution|share|exposure|mix))|((?:revenue|sales|cost|book|portfolio|customer|export|import|raw material|input)\s*(?:mix|share|contribution|exposure))|(\d+(?:\.\d+)?\s*(?:per cent|percent)\s*(?:of|from))/i;

export function hasMixDisclosure(quote: string): boolean {
  return MIX_DISCLOSURE.test(quote);
}

export const ExtractedEdgeSchema = z.object({
  factor_id: z.enum(MACRO_FACTORS),
  polarity: z.enum(["positive", "negative", "mixed"]),
  exposure_pct_if_disclosed: z.number().min(0).max(100).nullable(),
  severity: z.number().int().min(1).max(3),
  verbatim_quote: z.string().min(24).max(600),
  excerpt_id: z.string().min(2).max(12),
  dimension: z.enum(EDGE_DIMENSIONS),
});

export const ExtractedGraphSchema = z.object({
  edges: z.array(ExtractedEdgeSchema).max(16),
  note: z.string().max(240).optional(),
});

export type ExtractedEdge = z.infer<typeof ExtractedEdgeSchema>;

/**
 * Convert model edges into storage edges, dropping any quote that is not a
 * verbatim substring of the chunk it claims to come from.
 */
export function verifyExtractedEdges(
  extracted: ExtractedEdge[],
  chunks: ChunkRef[],
): { verified: RiskEdge[]; dropped: Array<{ reason: string; edge: ExtractedEdge }> } {
  const byId = new Map(chunks.map((c) => [c.excerptId.toUpperCase(), c]));
  const verified: RiskEdge[] = [];
  const dropped: Array<{ reason: string; edge: ExtractedEdge }> = [];
  const seen = new Set<string>();

  for (const edge of extracted) {
    const chunk = byId.get(edge.excerpt_id.toUpperCase());
    if (!chunk) {
      dropped.push({ reason: "unknown_excerpt_id", edge });
      continue;
    }
    if (!quoteExists(edge.verbatim_quote, chunk.content)) {
      dropped.push({ reason: "quote_not_verbatim", edge });
      continue;
    }
    if (!hasMaterialAttribution(edge.verbatim_quote)) {
      dropped.push({ reason: "boilerplate_without_attribution", edge });
      continue;
    }
    const key = `${edge.factor_id}|${edge.polarity}|${chunk.pageNumber}|${normalizeForMatch(edge.verbatim_quote).slice(0, 80)}`;
    if (seen.has(key)) {
      dropped.push({ reason: "duplicate_edge", edge });
      continue;
    }
    seen.add(key);
    verified.push({
      factor_id: edge.factor_id,
      polarity: edge.polarity,
      exposure_pct_if_disclosed:
        edge.exposure_pct_if_disclosed !== null && hasMixDisclosure(edge.verbatim_quote)
          ? edge.exposure_pct_if_disclosed
          : null,
      severity: edge.severity as 1 | 2 | 3,
      verbatim_quote: edge.verbatim_quote,
      doc_id: chunk.docId,
      page_number: chunk.pageNumber,
      dimension: edge.dimension,
      source_type: "filing",
    });
  }
  return { verified, dropped };
}

/**
 * Deterministic ETF exposure. Never sent to a model: an ETF has no concall and
 * its factor exposure is mechanical.
 */
export function etfEdges(symbol: string, companyName?: string | null): RiskEdge[] {
  const rule = etfRuleFor(symbol, companyName);
  if (!rule) return [];
  return [
    {
      factor_id: rule.factor,
      polarity: "negative",
      exposure_pct_if_disclosed: 100,
      severity: 3,
      verbatim_quote: `Deterministic ETF rule: ${rule.label} NAV tracks ${factorLabel(rule.factor)}; a market move in that factor passes through to the fund one-for-one.`,
      doc_id: "DETERMINISTIC:ETF_RULE",
      page_number: 0,
      dimension: "true_economic_theme",
      source_type: "deterministic_etf",
    },
  ];
}

export interface StoredGraph {
  isin: string;
  fiscalPeriod: string;
  sourceDocId: string;
  edges: RiskEdge[];
  verifiedEdgeCount: number;
  droppedEdgeCount: number;
  updatedAt: string;
}

interface GraphRow {
  isin: string;
  fiscal_period: string;
  source_doc_id: string;
  edges_json: unknown;
  verified_edge_count: number;
  dropped_edge_count: number;
  updated_at: string;
}

function parseEdges(raw: unknown): RiskEdge[] {
  if (!Array.isArray(raw)) return [];
  const out: RiskEdge[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    if (!isMacroFactor(e.factor_id)) continue;
    if (e.polarity !== "positive" && e.polarity !== "negative" && e.polarity !== "mixed") continue;
    if (typeof e.severity !== "number" || ![1, 2, 3].includes(e.severity)) continue;
    if (typeof e.verbatim_quote !== "string" || typeof e.doc_id !== "string") continue;
    if (typeof e.page_number !== "number") continue;
    out.push({
      factor_id: e.factor_id,
      polarity: e.polarity,
      exposure_pct_if_disclosed:
        typeof e.exposure_pct_if_disclosed === "number" ? e.exposure_pct_if_disclosed : null,
      severity: e.severity as 1 | 2 | 3,
      verbatim_quote: e.verbatim_quote,
      doc_id: e.doc_id,
      page_number: e.page_number,
      dimension: (EDGE_DIMENSIONS as readonly string[]).includes(String(e.dimension))
        ? (e.dimension as EdgeDimension)
        : "true_economic_theme",
      source_type: e.source_type === "deterministic_etf" ? "deterministic_etf" : "filing",
    });
  }
  return out;
}

export async function loadRiskGraphs(isins: string[]): Promise<Map<string, StoredGraph>> {
  const clean = [...new Set(isins.map((i) => i.trim().toUpperCase()).filter(Boolean))];
  if (clean.length === 0) return new Map();
  const rows = await query<GraphRow>(
    `select isin, fiscal_period, source_doc_id, edges_json,
            verified_edge_count, dropped_edge_count, updated_at
       from company_risk_graph
      where isin = any($1::text[])
      order by isin, updated_at desc`,
    [clean],
  );
  const out = new Map<string, StoredGraph>();
  for (const row of rows) {
    // The first row per ISIN is the newest, because of the order by.
    if (out.has(row.isin)) continue;
    out.set(row.isin, {
      isin: row.isin,
      fiscalPeriod: row.fiscal_period,
      sourceDocId: row.source_doc_id,
      edges: parseEdges(row.edges_json),
      verifiedEdgeCount: Number(row.verified_edge_count),
      droppedEdgeCount: Number(row.dropped_edge_count),
      updatedAt: row.updated_at,
    });
  }
  return out;
}

export async function upsertRiskGraph(graph: VerifiedGraph): Promise<void> {
  await query(
    `insert into company_risk_graph
       (isin, fiscal_period, source_doc_id, edges_json,
        verified_edge_count, dropped_edge_count, updated_at)
     values ($1, $2, $3, $4::jsonb, $5, $6, now())
     on conflict (isin, fiscal_period, source_doc_id) do update set
       edges_json = excluded.edges_json,
       verified_edge_count = excluded.verified_edge_count,
       dropped_edge_count = excluded.dropped_edge_count,
       updated_at = now()`,
    [
      graph.isin,
      graph.fiscal_period,
      graph.source_doc_id,
      JSON.stringify(graph.edges),
      graph.verified_edge_count,
      graph.dropped_edge_count,
    ],
  );
}

export async function graphCount(): Promise<{ graphs: number; edges: number }> {
  const rows = await query<{ graphs: string; edges: string }>(
    `select count(*)::text as graphs,
            coalesce(sum(verified_edge_count), 0)::text as edges
       from company_risk_graph`,
  );
  return { graphs: Number(rows[0]?.graphs ?? 0), edges: Number(rows[0]?.edges ?? 0) };
}
