import { query } from "./db";
import { instrumentsForHoldings, stripBrokerSuffix, type InstrumentRow } from "./instrumentResolver";
import { classifyFiling, cleanFilingText } from "./announcementClassify";
import type { AnnouncementsResponse, PortfolioAnnouncement } from "./uiTypes";
import { runAfterResponse } from "./background";

/**
 * Live BSE corporate-announcement feed for the active portfolio.
 *
 * Nothing in this file invents a filing. Rows come from BSE's public
 * `AnnSubCategoryGetData` endpoint, or — when that endpoint is missing a scrip
 * code or refusing requests — from the announcements already stored in
 * `indexed_stocks` by the on-demand ingest. Every row carries the official
 * attachment URL so the reader can verify the primary source.
 */

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CACHE_TTL_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 12_000;
const CONCURRENCY = 3;
/** BSE's edge soft-blocks bursts, so keep a minimum gap between API calls. */
const MIN_GAP_MS = 350;

export const ANNOUNCEMENT_WINDOWS = [7, 30, 90] as const;
export type AnnouncementWindow = (typeof ANNOUNCEMENT_WINDOWS)[number];

export function isAnnouncementWindow(value: unknown): value is AnnouncementWindow {
  return value === 7 || value === 30 || value === 90;
}

interface BseRow {
  NEWSID?: string;
  NEWSSUB?: string;
  HEADLINE?: string;
  MORE?: string;
  NEWS_DT?: string;
  DT_TM?: string;
  CATEGORYNAME?: string;
  SUBCATNAME?: string | null;
  ATTACHMENTNAME?: string | null;
  CRITICALNEWS?: string | number | null;
  PDFFLAG?: number | null;
}

interface BsePayload {
  Table?: BseRow[];
  Table1?: Array<{ ROWCNT?: number }>;
}

/* ------------------------------------------------------------------ caching */

const memory = new Map<string, { at: number; items: PortfolioAnnouncement[] }>();
const MEMORY_CACHE_MAX = 500;

function memoryGet(key: string): PortfolioAnnouncement[] | null {
  const hit = memory.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    memory.delete(key);
    return null;
  }
  return hit.items;
}

/** Ignore the TTL: used only when a live refresh fails and stale rows beat none. */
function memoryPeek(key: string): PortfolioAnnouncement[] | null {
  return memory.get(key)?.items ?? null;
}

function pruneMemory(): void {
  const now = Date.now();
  for (const [key, entry] of memory) {
    if (now - entry.at > CACHE_TTL_MS) memory.delete(key);
  }
  while (memory.size > MEMORY_CACHE_MAX) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
}

function memorySet(key: string, items: PortfolioAnnouncement[]): void {
  memory.delete(key);
  memory.set(key, { at: Date.now(), items });
  pruneMemory();
}

/**
 * Server-side TTL cache. The table is optional: on a database that predates the
 * migration the read fails silently and the in-process map still prevents BSE
 * from being hammered for the life of the server.
 */
async function readDbCache(
  scrip: string,
  days: number,
  allowStale = false,
): Promise<PortfolioAnnouncement[] | null> {
  try {
    const rows = allowStale
      ? await query<{ payload: PortfolioAnnouncement[] }>(
          `select payload from announcement_cache
            where scrip_code = $1 and days = $2
              and fetched_at > now() - interval '7 days'
            limit 1`,
          [scrip, days],
        )
      : await query<{ payload: PortfolioAnnouncement[] }>(
          `select payload from announcement_cache
            where scrip_code = $1 and days = $2
              and fetched_at > now() - interval '30 minutes'`,
          [scrip, days],
        );
    const payload = rows[0]?.payload;
    return Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

/** Preload fresh cache rows for all scrips in one query instead of N reads. */
async function preloadDbCache(
  scrips: string[],
  days: number,
): Promise<Map<string, PortfolioAnnouncement[]>> {
  const out = new Map<string, PortfolioAnnouncement[]>();
  if (scrips.length === 0) return out;
  try {
    const rows = await query<{ scrip_code: string; payload: PortfolioAnnouncement[] }>(
      `select scrip_code, payload
         from announcement_cache
        where scrip_code = any($1::text[])
          and days = $2
          and fetched_at > now() - interval '30 minutes'`,
      [scrips, days],
    );
    for (const row of rows) {
      if (Array.isArray(row.payload)) out.set(row.scrip_code, row.payload);
    }
  } catch {
    // Optional table / database blip: live fetch still runs.
  }
  return out;
}

async function writeDbCache(scrip: string, days: number, items: PortfolioAnnouncement[]): Promise<void> {
  try {
    await query(
      `insert into announcement_cache (scrip_code, days, payload, fetched_at)
       values ($1, $2, $3::jsonb, now())
       on conflict (scrip_code, days) do update
         set payload = excluded.payload, fetched_at = now()`,
      [scrip, days, JSON.stringify(items)],
    );
  } catch {
    // Cache write is best-effort; the feed must still render.
  }
}

/* ------------------------------------------------------------------- BSE I/O */

let cookieCache: { value: string; at: number } | null = null;
let cookieInflight: Promise<string> | null = null;

async function bseCookie(force = false): Promise<string> {
  if (!force && cookieCache && Date.now() - cookieCache.at < 10 * 60 * 1000) return cookieCache.value;
  if (cookieInflight) return cookieInflight;

  cookieInflight = (async () => {
    const res = await fetch("https://www.bseindia.com/", {
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const jar = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    if (!res.ok || jar.length === 0) throw new Error(`bse_home_${res.status}`);
    const value = jar.map((c) => c.split(";")[0]).join("; ");
    cookieCache = { value, at: Date.now() };
    return value;
  })().finally(() => {
    cookieInflight = null;
  });

  return cookieInflight;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Serialise the start of every BSE call. Concurrency alone still bursts four
 * requests in the same millisecond, which is exactly what the edge throttles.
 */
let nextSlotAt = 0;
async function pace(): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, nextSlotAt - now);
  nextSlotAt = Math.max(now, nextSlotAt) + MIN_GAP_MS;
  if (wait > 0) await sleep(wait);
}

/** Exchange dates are IST; a UTC slice would slip a day between 00:00 and 05:30 IST. */
function bseDate(offsetDays: number): string {
  const istMs = Date.now() + 5.5 * 60 * 60 * 1000 - offsetDays * 24 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10).replace(/-/g, "");
}

async function requestPage(
  scrip: string,
  days: number,
  page: number,
  attempt = 0,
): Promise<BsePayload> {
  const cookie = await bseCookie();
  const url =
    `https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?` +
    `pageno=${page}&strCat=&strPrevDate=${bseDate(days)}&strScrip=${encodeURIComponent(scrip)}` +
    `&strSearch=P&strToDate=${bseDate(0)}&strType=C&subcategory=-1`;

  await pace();

  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        "user-agent": UA,
        accept: "application/json, text/plain, */*",
        "accept-language": "en-US,en;q=0.9",
        origin: "https://www.bseindia.com",
        referer: "https://www.bseindia.com/companies-listing/corporate-filings-announcements",
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-site",
        cookie,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    if (attempt < 2) {
      await sleep(600 * (attempt + 1));
      return requestPage(scrip, days, page, attempt + 1);
    }
    throw new Error("bse_unreachable");
  }

  // BSE's edge rejects stale sessions with 403/429; refresh the cookie and back off.
  if (res.status === 403 || res.status === 429) {
    if (attempt < 2) {
      await bseCookie(true);
      await sleep(900 * (attempt + 1));
      return requestPage(scrip, days, page, attempt + 1);
    }
    throw new Error(`bse_rate_limited_${res.status}`);
  }
  if (!res.ok) throw new Error(`bse_http_${res.status}`);

  const text = await res.text();
  let payload: BsePayload;
  try {
    payload = JSON.parse(text) as BsePayload;
  } catch {
    throw new Error("bse_bad_payload");
  }

  if (isPlaceholderTable(Array.isArray(payload.Table) ? payload.Table : [])) {
    if (attempt < 2) {
      await bseCookie(true);
      await sleep(1200 * (attempt + 1));
      return requestPage(scrip, days, page, attempt + 1);
    }
    throw new Error("bse_throttled");
  }

  return payload;
}

/**
 * BSE's edge answers a throttled client with HTTP 200 and a single placeholder
 * row (`{"Table":[{"Column1":1}]}`) instead of 429. Treat that as a failure, not
 * as "this company filed nothing", so the caller retries and never caches it.
 */
function isPlaceholderTable(table: BseRow[]): boolean {
  if (table.length === 0) return false;
  return table.every((row) => !row.NEWSID && !row.NEWSSUB && "Column1" in (row as Record<string, unknown>));
}

async function fetchScripRows(scrip: string, days: number): Promise<BseRow[]> {
  const rows: BseRow[] = [];
  let total = Number.POSITIVE_INFINITY;
  for (let page = 1; page <= 3 && rows.length < total; page++) {
    const payload = await requestPage(scrip, days, page);
    const table = Array.isArray(payload.Table) ? payload.Table : [];
    if (isPlaceholderTable(table)) throw new Error("bse_throttled");
    total = Number(payload.Table1?.[0]?.ROWCNT ?? table.length);
    rows.push(...table);
    if (table.length === 0) break;
  }
  return rows.slice(0, 150);
}

/* --------------------------------------------------------------- normalising */

function bseIsoTimestamp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value) return null;
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}+05:30`;
  const parsed = new Date(withZone);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function pdfUrl(attachment: string | null | undefined, _flag: number | null | undefined): string | null {
  const name = attachment?.trim();
  // `PDFFLAG` is unreliable (some SAST rows carry an attachment but flag 0), so
  // the presence of the attachment name is the authority.
  if (!name) return null;
  if (/^https?:\/\//i.test(name)) return name;
  return `https://www.bseindia.com/xml-data/corpfiling/AttachLive/${encodeURIComponent(name)}`;
}

function toAnnouncement(
  row: BseRow,
  context: { ticker: string; company: string; isin: string | null },
): PortfolioAnnouncement | null {
  const subject = cleanFilingText(row.NEWSSUB);
  const headlineText = cleanFilingText(row.HEADLINE);
  const more = cleanFilingText(row.MORE);
  if (!subject && !headlineText) return null;

  const publishedAt = bseIsoTimestamp(row.NEWS_DT ?? row.DT_TM);
  if (!publishedAt) return null;

  const classified = classifyFiling(
    {
      subject,
      headline: headlineText,
      more,
      exchangeCategory: row.CATEGORYNAME ?? null,
      exchangeSubcategory: row.SUBCATNAME ?? null,
      critical: String(row.CRITICALNEWS ?? "") === "1",
    },
    context.company,
  );

  return {
    id: `bse:${row.NEWSID ?? `${context.ticker}:${publishedAt}:${subject.slice(0, 40)}`}`,
    ticker: context.ticker,
    company: context.company,
    isin: context.isin,
    category: classified.category,
    sentiment: classified.sentiment,
    headline: classified.headline,
    summary: classified.summary,
    pdfUrl: pdfUrl(row.ATTACHMENTNAME, row.PDFFLAG),
    publishedAt,
    source: "BSE",
    score: classified.score,
  };
}

/* -------------------------------------------------------------- stored files */

interface StoredAnnouncement {
  date?: string | null;
  headline?: string | null;
  summary?: string | null;
  pdfUrl?: string | null;
  source?: string | null;
}

/**
 * Fallback: announcements already scraped into `indexed_stocks.filings`. They
 * are real exchange filings (Screener surfaces BSE notices and links the PDF),
 * just cached at ingest time rather than fetched live.
 */
async function storedFor(
  missing: Array<{ ticker: string; company: string; isin: string | null }>,
  days: number,
): Promise<Map<string, PortfolioAnnouncement[]>> {
  const out = new Map<string, PortfolioAnnouncement[]>();
  if (missing.length === 0) return out;

  let rows: Array<{ ticker: string; company: string | null; filings: StoredAnnouncement[] | null }>;
  try {
    rows = await query(
      `select ticker, company, filings from indexed_stocks
        where upper(ticker) = any($1::text[])`,
      [missing.map((m) => m.ticker.toUpperCase())],
    );
  } catch {
    return out;
  }

  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  for (const row of rows) {
    const meta = missing.find((m) => m.ticker.toUpperCase() === row.ticker.toUpperCase());
    if (!meta) continue;
    const stored = Array.isArray(row.filings) ? row.filings : [];
    const items: PortfolioAnnouncement[] = [];
    for (const filing of stored) {
      const publishedAt = bseIsoTimestamp(filing.date ?? null);
      if (!publishedAt) continue;
      if (new Date(publishedAt).getTime() < cutoff) continue;
      const headline = cleanFilingText(filing.headline);
      if (!headline) continue;
      // Screener prefixes its summaries with the statement date ("15 Dec - ...")
      // and sometimes ends with a bare date; the card already carries both.
      const storedSummary = cleanFilingText(filing.summary)
        .replace(/^\d{1,2}\s+[A-Z][a-z]{2,}\s*[-–]\s*/, "")
        .replace(/\s+\d{1,2}\s+[A-Z][a-z]{2,}\.?$/, "");
      const classified = classifyFiling(
        { subject: headline, headline, more: storedSummary },
        row.company ?? meta.company,
      );
      items.push({
        id: `stored:${row.ticker}:${publishedAt}:${headline.slice(0, 32)}`,
        ticker: meta.ticker,
        company: row.company ?? meta.company,
        isin: meta.isin,
        category: classified.category,
        sentiment: classified.sentiment,
        headline: classified.headline,
        summary: classified.summary,
        pdfUrl: filing.pdfUrl ?? null,
        publishedAt,
        source: "Stored filing",
        score: classified.score - 10,
      });
    }
    if (items.length > 0) out.set(meta.ticker.toUpperCase(), items);
  }
  return out;
}

/* ------------------------------------------------------------ LLM enrichment */

/**
 * Optional, opt-in rewrite of the few material (red / green) filings per scrip.
 * Off by default: deterministic text is already grounded in the exchange body
 * and the live provider chain is not assumed to be healthy. When enabled, only
 * numbers already present in the filing text survive validation.
 */
async function enrichMaterial(items: PortfolioAnnouncement[]): Promise<PortfolioAnnouncement[]> {
  if (process.env.ANNOUNCEMENTS_LLM !== "1") return items;
  const eligible = items.filter((i) => i.sentiment !== "neutral").slice(0, 6);
  if (eligible.length === 0) return items;

  try {
    const [{ routeLLM }, { z }] = await Promise.all([import("./llmRouter"), import("zod")]);
    const schema = z.object({
      filings: z.array(
        z.object({
          id: z.string(),
          headline: z.string(),
          summary: z.string(),
        }),
      ),
    });
    const payload = eligible.map((i) => ({
      id: i.id,
      company: i.company,
      category: i.category,
      exchangeText: i.summary,
    }));
    const result = await Promise.race([
      routeLLM(
        "You rewrite Indian exchange filings for retail investors. Use ONLY facts and numbers present in the provided exchange text. 5 to 10 word headline, at most two sentences of summary. No advice, no price targets, no forecasts. Return JSON.",
        JSON.stringify(payload),
        schema,
        { route: "public_filing", maxOutputTokens: 900, allowDegraded: false, telemetryRoute: "announcements" },
      ),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("announcement_llm_timeout")), 15_000)),
    ]);

    if ("degraded" in result || !("data" in result)) return items;
    const byId = new Map(result.data.filings.map((f) => [f.id, f]));
    return items.map((item) => {
      const rewrite = byId.get(item.id);
      if (!rewrite) return item;
      const headline = cleanFilingText(rewrite.headline);
      const summary = cleanFilingText(rewrite.summary);
      if (headline.split(/\s+/).length < 3 || headline.length > 120) return item;
      if (summary.length < 30 || summary.length > 320) return item;
      // Never let the model introduce a figure the filing did not contain.
      const sourceDigits = item.summary.replace(/[^0-9]/g, "");
      const invented = (summary.match(/\d[\d,.]*/g) ?? []).some(
        (n) => !sourceDigits.includes(n.replace(/[^0-9]/g, "")),
      );
      if (invented) return item;
      return { ...item, headline, summary };
    });
  } catch {
    return items;
  }
}

/* --------------------------------------------------------------- orchestration */

function humanReason(code: string): string {
  if (code === "bse_throttled") return "BSE rate-limited the request (soft block).";
  if (code.startsWith("bse_home_")) return "BSE session could not be opened.";
  if (code.startsWith("bse_rate_limited_") || code.startsWith("bse_http_403")) return "BSE rate-limited this request.";
  if (code.startsWith("bse_http_")) return "BSE returned an error for this scrip.";
  if (code === "bse_unreachable") return "BSE did not respond in time.";
  if (code === "bse_bad_payload") return "BSE returned an unreadable payload.";
  return "The exchange feed could not be read for this scrip.";
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

interface ResolvedHolding {
  ticker: string;
  company: string;
  isin: string | null;
  scrip: string | null;
}

export async function loadAnnouncements(
  holdings: Array<{ symbol: string; isin?: string | null; isEtf?: boolean }>,
  days: AnnouncementWindow,
): Promise<AnnouncementsResponse> {
  const skippedEtfs: string[] = [];
  let instruments = new Map<string, InstrumentRow>();
  try {
    instruments = await instrumentsForHoldings(holdings);
  } catch {
    // Instrument resolution is a convenience, not a prerequisite: symbol-only
    // holdings still fall back to stored filings below.
  }

  const resolved: ResolvedHolding[] = [];
  const seen = new Set<string>();

  for (const holding of holdings) {
    const symbol = stripBrokerSuffix(holding.symbol || "");
    const instrument =
      (holding.isin ? instruments.get(holding.isin.toUpperCase()) : undefined) ??
      instruments.get(symbol.toUpperCase()) ??
      null;

    if (holding.isEtf || instrument?.assetType === "ETF" || instrument?.assetType === "OTHER") {
      if (symbol) skippedEtfs.push(symbol);
      continue;
    }

    const ticker = (instrument?.nseSymbol ?? symbol).toUpperCase();
    if (!ticker || seen.has(ticker)) continue;
    seen.add(ticker);

    resolved.push({
      ticker,
      company: instrument?.companyName ?? ticker,
      isin: instrument?.isin ?? holding.isin?.toUpperCase() ?? null,
      scrip: instrument?.bseScripCode ?? null,
    });
  }

  const failures: Array<{ ticker: string; code: string; reason: string }> = [];
  const live: string[] = [];
  const cached: string[] = [];
  const storedUsed = new Set<string>();
  const collected: PortfolioAnnouncement[] = [];

  const fetches = resolved.filter((h) => Boolean(h.scrip));
  const withoutScrip = resolved.filter((h) => !h.scrip);

  // One batched cache read for every scrip that missed the in-process map.
  const pendingCacheScrips = fetches
    .filter((h) => !memoryGet(`${h.scrip}:${days}`))
    .map((h) => h.scrip as string);
  const preloaded = await preloadDbCache(pendingCacheScrips, days);

  const results = await mapLimit(fetches, CONCURRENCY, async (holding) => {
    const scrip = holding.scrip as string;
    const key = `${scrip}:${days}`;

    const fromMemory = memoryGet(key);
    if (fromMemory) {
      cached.push(holding.ticker);
      return { holding, items: fromMemory, code: null as string | null };
    }

    const fromDb = preloaded.get(scrip);
    if (fromDb) {
      memorySet(key, fromDb);
      cached.push(holding.ticker);
      return { holding, items: fromDb, code: null as string | null };
    }

    try {
      const rows = await fetchScripRows(scrip, days);
      const items = rows
        .map((row) => toAnnouncement(row, holding))
        .filter((item): item is PortfolioAnnouncement => Boolean(item));
      const enriched = await enrichMaterial(items);
      memorySet(key, enriched);
      runAfterResponse(() => writeDbCache(scrip, days, enriched));
      live.push(holding.ticker);
      return { holding, items: enriched, code: null as string | null };
    } catch (err) {
      const code = err instanceof Error ? err.message : "bse_unknown";
      // A 25-minute-old payload beats no payload; serve it and skip the failure
      // note so the reader is not warned about a scrip that still has data.
      const stale = memoryPeek(key) ?? (await readDbCache(scrip, days, true));
      if (stale && stale.length > 0) {
        memorySet(key, stale);
        cached.push(holding.ticker);
        return { holding, items: stale, code: null as string | null };
      }
      failures.push({ ticker: holding.ticker, code, reason: humanReason(code) });
      return { holding, items: [] as PortfolioAnnouncement[], code };
    }
  });

  for (const result of results) collected.push(...result.items);

  // Only the scrips that could not be read live lean on the stored index.
  const fallbackTargets = [
    ...withoutScrip,
    ...results.filter((r) => r.code !== null).map((r) => r.holding),
  ];
  if (fallbackTargets.length > 0) {
    const stored = await storedFor(fallbackTargets, days);
    for (const [ticker, items] of stored) {
      const alreadyHave = collected.some((item) => item.ticker.toUpperCase() === ticker);
      if (!alreadyHave) {
        collected.push(...items);
        storedUsed.add(ticker);
      }
    }
    if (withoutScrip.length > 0) {
      for (const holding of withoutScrip) {
        if (!stored.has(holding.ticker.toUpperCase())) {
          failures.push({
            ticker: holding.ticker,
            code: "no_bse_scrip",
            reason: "No BSE scrip code is mapped for this holding.",
          });
        }
      }
    }
  }

  // One row per filing: the same attachment can appear twice across pages.
  const deduped = new Map<string, PortfolioAnnouncement>();
  for (const item of collected) {
    const key = `${item.id}`;
    const existing = deduped.get(key);
    if (!existing || item.score > existing.score) deduped.set(key, item);
  }
  const announcements = [...deduped.values()].sort(
    (a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime(),
  );

  const counts = { negative: 0, positive: 0, neutral: 0 };
  for (const item of announcements) counts[item.sentiment] += 1;

  // A scrip that failed live but was served from the stored index is not a
  // failure from the reader's point of view.
  const covered = new Set(announcements.map((item) => item.ticker.toUpperCase()));
  const effectiveFailures = failures.filter((f) => !covered.has(f.ticker.toUpperCase()));

  let emptyState: string | null = null;
  if (announcements.length === 0) {
    if (resolved.length === 0) {
      emptyState = "This portfolio has no exchange-listed equity holdings, so there are no announcements to show.";
    } else if (effectiveFailures.length === resolved.length) {
      emptyState = "BSE did not return a usable feed for these holdings. Nothing is filled in with placeholder filings — retry in a moment.";
    } else {
      emptyState = `No corporate announcements were filed for these holdings in the last ${days} days.`;
    }
  }

  return {
    asOf: new Date().toISOString(),
    days,
    announcements,
    meta: {
      equityHoldings: resolved.length,
      skippedEtfs,
      live: live.length,
      cached: cached.length,
      storedFallbacks: [...storedUsed],
      failed: effectiveFailures,
      counts,
      emptyState,
    },
  };
}
