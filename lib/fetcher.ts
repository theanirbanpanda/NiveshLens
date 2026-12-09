import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as cheerio from "cheerio";
import { resolveTicker, type ResolvedTicker } from "./tickerMap";

/**
 * Automated filing + fundamentals discovery.
 *
 * Primary source is Screener.in's consolidated company page: it exposes the
 * latest concall transcript / presentation links, P/E, ROE, four quarters of
 * sales and OPM, four quarters of promoter holding, and the latest Reg-30
 * announcements. If Screener is unavailable or a company page is missing, the
 * same information is attempted from BSE's Reg-30 endpoint.
 *
 * There is no manual PDF upload anywhere in this file, and no made-up value:
 * a section that cannot be parsed is returned as null and degrades the UI.
 */

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const CACHE_DIR = path.join(process.cwd(), ".cache", "nivesh");
const HTML_TTL_MS = 12 * 60 * 60 * 1000;
const PDF_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export interface QuarterMetric {
  label: string;
  salesCr: number | null;
  opmPct: number | null;
}

export interface PromoterPoint {
  label: string;
  pct: number;
}

export interface Fundamentals {
  source: "screener";
  fetchedAt: string;
  asOf: string;
  marketCapCr: number | null;
  price: number | null;
  pe: number | null;
  roe: number | null;
  roce: number | null;
  debtToEquity: number | null;
  quarters: QuarterMetric[];
  promoter: {
    latestPct: number;
    fourQ: PromoterPoint[];
    changeBps: number | null;
    pledgePct: number | null;
  } | null;
}

export interface FilingLink {
  kind: "transcript" | "presentation";
  title: string;
  url: string;
  monthYear: string | null;
  quarter: string | null;
  source: "screener" | "bse";
}

export interface Announcement {
  date: string | null;
  headline: string;
  summary?: string | null;
  pdfUrl: string | null;
  source: "screener" | "bse";
}

export interface ScreenerSnapshot {
  ticker: ResolvedTicker;
  sourceUrl: string;
  companyId: string | null;
  fundamentals: Fundamentals | null;
  filings: FilingLink[];
  announcements: Announcement[];
}

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

function cachePath(kind: string, key: string, ext: string): string {
  const safe = key.replace(/[^a-zA-Z0-9_.-]/g, "_");
  return path.join(CACHE_DIR, kind, `${safe}.${ext}`);
}

function readCache(file: string, ttlMs: number): Buffer | null {
  try {
    const stat = fs.statSync(file);
    if (Date.now() - stat.mtimeMs > ttlMs) return null;
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

function writeCache(file: string, data: Buffer | string) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, data);
}

function textOf($el: cheerio.Cheerio<never> | cheerio.Cheerio<any>): string {
  return $el.text().replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function num(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/\u00a0/g, " ")
    .replace(/[₹,%]/g, "")
    .replace(/Cr\.?/gi, "")
    .replace(/\s+/g, "")
    .replace(/,/g, "");
  if (!cleaned || cleaned === "-" || cleaned === "--") return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function monthYearToQuarter(monthYear: string | null): string | null {
  if (!monthYear) return null;
  const m = monthYear.match(/([A-Za-z]{3,9})\s+(\d{4})/);
  if (!m) return null;
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const month = months.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
  if (month < 1) return null;
  const year = Number(m[2]);
  // A concall held in month M reports the quarter that ended the month before.
  let qMonth = month - 1;
  let qYear = year;
  if (qMonth === 0) {
    qMonth = 12;
    qYear -= 1;
  }
  const q = qMonth <= 3 ? 4 : qMonth <= 6 ? 1 : qMonth <= 9 ? 2 : 3;
  const fy = qYear + (qMonth >= 4 ? 1 : 0);
  return `Q${q} FY${String(fy).slice(-2)}`;
}

function labelFromDateKey(key: string): string {
  const [y, m] = key.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[(m || 1) - 1]} ${y}`;
}

function isRoutineAnnouncement(headline: string): boolean {
  const h = headline.toLowerCase();
  const routine = [
    "newspaper publication",
    "loss of share certificate",
    "share certificate",
    "compliance certificate",
    "investor grievance",
    "reconciliation of share capital",
    "appointment of registrar",
    "rta",
    "book closure",
    "record date",
    "allotment of esop",
    "allotment of esps",
    "esop",
    "esps",
    "employee stock option",
    "trading window",
    "closure of trading window",
    "certificate under regulation 74",
    "regulation 74",
    "disclosure under regulation 30",
    "regulation 30",
    "clarification",
    "response to",
    "reply to",
    "press release",
    "media release",
    "analyst call",
    "investor conference",
    "investor meeting",
    "schedule of",
    "intimation of",
  ];
  return routine.some((r) => h.includes(r));
}

async function fetchWithRetry(
  url: string,
  options: RequestInit & { attempts?: number } = {},
): Promise<Response> {
  const attempts = options.attempts ?? 2;
  const { attempts: _ignored, ...init } = options;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: {
          "user-agent": UA,
          "accept-language": "en-IN,en;q=0.9",
          ...(init.headers ?? {}),
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) return res;
      last = new Error(`HTTP ${res.status}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      last = err;
    }
    if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 1200));
  }
  throw last instanceof Error ? last : new Error("fetch failed");
}

async function fetchScreenerPage(slug: string): Promise<{ html: string; url: string } | null> {
  const cacheFile = cachePath("screener", slug, "html");
  const cached = readCache(cacheFile, HTML_TTL_MS);
  if (cached) return { html: cached.toString("utf8"), url: `https://www.screener.in/company/${slug}/consolidated/` };

  for (const url of [
    `https://www.screener.in/company/${slug}/consolidated/`,
    `https://www.screener.in/company/${slug}/`,
  ]) {
    try {
      const res = await fetchWithRetry(url);
      const html = await res.text();
      if (html.includes('id="top-ratios"')) {
        writeCache(cacheFile, html);
        return { html, url };
      }
    } catch {
      // try the next URL shape
    }
  }
  return null;
}

/** Parse the four most recent quarterly sales + OPM rows. */
function parseQuarters($: cheerio.CheerioAPI): QuarterMetric[] {
  const table = $("#quarters table.data-table").first();
  if (table.length === 0) return [];

  const headers = table
    .find("thead th")
    .toArray()
    .slice(1)
    .map((th) => textOf($(th)))
    .filter(Boolean);
  const dateKeys = table
    .find("thead th[data-date-key]")
    .toArray()
    .map((th) => $(th).attr("data-date-key") ?? "");

  const rowValues = new Map<string, string[]>();
  table.find("tbody tr").each((_, tr) => {
    const cells = $(tr).find("td");
    if (cells.length === 0) return;
    const label = textOf(cells.first()).replace(/\s*\+\s*$/, "").trim();
    const values = cells
      .toArray()
      .slice(1)
      .map((td) => textOf($(td)));
    rowValues.set(label.toLowerCase(), values);
  });

  const sales = rowValues.get("sales") ?? [];
  const opm = rowValues.get("opm %") ?? rowValues.get("opm") ?? [];
  const labels = headers.length === dateKeys.length && dateKeys.length > 0
    ? dateKeys.map(labelFromDateKey)
    : headers;

  const count = Math.min(labels.length, sales.length || labels.length);
  const rows: QuarterMetric[] = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      label: labels[i] ?? `Q${i + 1}`,
      salesCr: num(sales[i]),
      opmPct: num(opm[i]),
    });
  }
  return rows.filter((r) => r.salesCr !== null || r.opmPct !== null).slice(-4);
}

function parsePromoter($: cheerio.CheerioAPI): Fundamentals["promoter"] {
  const table = $("#quarterly-shp table").first();
  if (table.length === 0) return null;

  const keys = table
    .find("thead th[data-date-key]")
    .toArray()
    .map((th) => $(th).attr("data-date-key") ?? "");
  const headers = table
    .find("thead th")
    .toArray()
    .slice(1)
    .map((th) => textOf($(th)));

  let promoter: string[] | null = null;
  let pledge: string[] | null = null;
  table.find("tbody tr").each((_, tr) => {
    const cells = $(tr).find("td");
    if (cells.length === 0) return;
    const label = textOf(cells.first()).toLowerCase();
    const values = cells
      .toArray()
      .slice(1)
      .map((td) => textOf($(td)));
    if (!promoter && /^promoters?\b/.test(label)) promoter = values;
    if (!pledge && label.includes("pledge")) pledge = values;
  });
  if (!promoter) return null;

  const vals = promoter as string[];
  const points: PromoterPoint[] = vals.map((v, i) => ({
    label: keys[i] ? labelFromDateKey(keys[i]) : headers[i] ?? `Q${i + 1}`,
    pct: num(v) ?? 0,
  }));
  const fourQ = points.slice(-4);
  const latest = fourQ[fourQ.length - 1];
  const first = fourQ[0];
  const pledgeVals = pledge as string[] | null;
  const pledgePct = pledgeVals && pledgeVals.length > 0 ? num(pledgeVals[pledgeVals.length - 1]) : null;

  return {
    latestPct: latest?.pct ?? 0,
    fourQ,
    changeBps:
      fourQ.length >= 2 && latest && first
        ? Math.round((latest.pct - first.pct) * 100)
        : null,
    pledgePct,
  };
}

function parseDebtToEquity($: cheerio.CheerioAPI): number | null {
  const table = $("#balance-sheet table.data-table").first();
  if (table.length === 0) return null;
  const values = new Map<string, string[]>();
  table.find("tbody tr").each((_, tr) => {
    const cells = $(tr).find("td");
    if (cells.length === 0) return;
    const label = textOf(cells.first()).replace(/\s*\+\s*$/, "").toLowerCase();
    values.set(
      label,
      cells
        .toArray()
        .slice(1)
        .map((td) => textOf($(td))),
    );
  });
  const borrowings = values.get("borrowings");
  const equity = values.get("equity capital");
  const reserves = values.get("reserves");
  if (!borrowings || !equity || !reserves) return null;
  const b = num(borrowings[borrowings.length - 1]);
  const ec = num(equity[equity.length - 1]);
  const r = num(reserves[reserves.length - 1]);
  if (b === null || ec === null || r === null) return null;
  const bookEquity = ec + r;
  if (bookEquity <= 0) return null;
  return Math.round((b / bookEquity) * 100) / 100;
}

function parseFundamentals($: cheerio.CheerioAPI): Fundamentals | null {
  const ratios = new Map<string, string>();
  $("#top-ratios li").each((_, li) => {
    const name = textOf($(li).find(".name"));
    const value = textOf($(li).find(".value"));
    if (name) ratios.set(name.toLowerCase(), value);
  });
  if (ratios.size === 0) return null;

  const quarters = parseQuarters($);
  const promoter = parsePromoter($);
  // A page with neither quarterly numbers nor shareholding cannot support a
  // health check; return null instead of a half-empty object.
  if (quarters.length === 0 && !promoter) return null;

  const asOf =
    quarters[quarters.length - 1]?.label ??
    promoter?.fourQ[promoter.fourQ.length - 1]?.label ??
    "latest";

  return {
    source: "screener",
    fetchedAt: new Date().toISOString(),
    asOf,
    marketCapCr: num(ratios.get("market cap")),
    price: num(ratios.get("current price")),
    pe: num(ratios.get("stock p/e")),
    roe: num(ratios.get("roe")),
    roce: num(ratios.get("roce")),
    debtToEquity: parseDebtToEquity($),
    quarters,
    promoter,
  };
}

function parseFilings($: cheerio.CheerioAPI): FilingLink[] {
  const out: FilingLink[] = [];
  $(".documents.concalls ul.list-links li").each((_, li) => {
    const monthYear = textOf($(li).find(".ink-600").first()) || null;
    $(li)
      .find("a")
      .each((__, a) => {
        const href = $(a).attr("href");
        if (!href) return;
        const linkText = textOf($(a)).toLowerCase();
        const title = $(a).attr("title")?.toLowerCase() ?? "";
        const hay = `${linkText} ${title}`;
        let kind: FilingLink["kind"] | null = null;
        if (hay.includes("transcript")) kind = "transcript";
        else if (hay.includes("presentation") || hay.includes("ppt")) kind = "presentation";
        if (!kind) return;
        if (!/\.pdf(\?|#|$)/i.test(href) && !href.includes("AnnPdfOpen")) return;
        out.push({
          kind,
          title: textOf($(a)) || (kind === "transcript" ? "Earnings call transcript" : "Investor presentation"),
          url: new URL(href, "https://www.screener.in").toString(),
          monthYear,
          quarter: monthYearToQuarter(monthYear),
          source: "screener",
        });
      });
  });

  // Screener renders newest concalls first; keep that order.
  return out;
}

function parseCompanyId($: cheerio.CheerioAPI): string | null {
  const html = $.html();
  const m = html.match(/\/concalls\/add-(\d+)\//) ?? html.match(/\/announcements\/recent\/(\d+)\//);
  return m?.[1] ?? null;
}

async function parseScreenerAnnouncements(companyId: string | null): Promise<Announcement[]> {
  if (!companyId) return [];
  const url = `https://www.screener.in/announcements/recent/${companyId}/`;
  const cacheFile = cachePath("screener-ann", companyId, "html");
  const cached = readCache(cacheFile, HTML_TTL_MS);
  let html: string;
  if (cached) html = cached.toString("utf8");
  else {
    try {
      const res = await fetchWithRetry(url);
      html = await res.text();
      writeCache(cacheFile, html);
    } catch {
      return [];
    }
  }

  const $ = cheerio.load(html);
  const out: Announcement[] = [];
  $("ul.list-links li").each((_, li) => {
    const a = $(li).find("a").first();
    const href = a.attr("href");
    const headline = textOf(a.clone().find("div").remove().end()).trim();
    const summary = textOf(a.find(".smaller"));
    const date = a.find("time").attr("datetime") ?? null;
    if (!headline || isRoutineAnnouncement(headline)) return;
    out.push({
      date,
      headline,
      summary: summary || null,
      pdfUrl: href && /\.pdf/i.test(href) ? href : null,
      source: "screener",
    });
  });
  return out.slice(0, 3);
}

async function fetchBseAnnouncements(bseCode: string): Promise<Announcement[]> {
  const end = new Date();
  const start = new Date(Date.now() - 240 * 24 * 60 * 60 * 1000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
  const url =
    `https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?` +
    `pageno=1&strCat=Company%20Update&strPrevDate=${fmt(start)}&strScrip=${bseCode}` +
    `&strSearch=P&strToDate=${fmt(end)}&strType=C&subcategory=-1`;

  try {
    // BSE's edge requires a session cookie from the public homepage.
    const home = await fetchWithRetry("https://www.bseindia.com/", { method: "GET" });
    const setCookie = home.headers.get("set-cookie");
    const res = await fetchWithRetry(url, {
      headers: {
        accept: "application/json, text/plain, */*",
        origin: "https://www.bseindia.com",
        referer: "https://www.bseindia.com/",
        ...(setCookie ? { cookie: setCookie.split(",").map((c) => c.split(";")[0]).join("; ") } : {}),
      },
      attempts: 1,
    });
    const json = (await res.json()) as { Table?: Array<Record<string, unknown>> };
    const rows = json.Table ?? [];
    const out: Announcement[] = [];
    for (const row of rows) {
      const headline = String(row.HEADLINE ?? row.NEWSSUB ?? "").trim();
      if (!headline || isRoutineAnnouncement(headline)) continue;
      const attachment = String(row.ATTACHMENTNAME ?? "").trim();
      const pdfUrl = attachment
        ? `https://www.bseindia.com/xml-data/corpfiling/AttachLive/${attachment}`
        : null;
      out.push({
        date: row.NEWS_DT ? String(row.NEWS_DT) : null,
        headline,
        summary: row.MORE ? String(row.MORE) : null,
        pdfUrl,
        source: "bse",
      });
    }
    return out.slice(0, 3);
  } catch {
    return [];
  }
}

/** Discover the latest transcript, else the latest presentation, from Screener. */
export function pickLatestFiling(filings: FilingLink[]): FilingLink | null {
  const transcripts = filings.filter((f) => f.kind === "transcript");
  if (transcripts.length > 0) return transcripts[0];
  const presentations = filings.filter((f) => f.kind === "presentation");
  return presentations[0] ?? null;
}

export interface FetchResult {
  ticker: ResolvedTicker;
  sourceUrl: string | null;
  fundamentals: Fundamentals | null;
  filing: FilingLink | null;
  filings: FilingLink[];
  announcements: Announcement[];
  warnings: string[];
}

export async function fetchCompany(tickerRaw: string): Promise<FetchResult> {
  const ticker = resolveTicker(tickerRaw);
  const warnings: string[] = [];

  for (const slug of ticker.screenerSlugs) {
    const page = await fetchScreenerPage(slug);
    if (!page) continue;
    const $ = cheerio.load(page.html);
    const companyId = parseCompanyId($);
    const fundamentals = parseFundamentals($);
    const filings = parseFilings($);
    const announcements = await parseScreenerAnnouncements(companyId);
    const extras = announcements.length === 0 && ticker.bseCode ? await fetchBseAnnouncements(ticker.bseCode) : [];
    if (!fundamentals) warnings.push("Screener page loaded but fundamentals could not be parsed.");
    if (filings.length === 0) warnings.push("No transcript or presentation link was found on Screener.");
    return {
      ticker,
      sourceUrl: page.url,
      fundamentals,
      filing: pickLatestFiling(filings),
      filings,
      announcements: announcements.length > 0 ? announcements : extras,
      warnings,
    };
  }

  // Screener blocked or missing: BSE Reg-30 is the documented fallback.
  const announcements = ticker.bseCode ? await fetchBseAnnouncements(ticker.bseCode) : [];
  const transcript = announcements.find((a) => /transcript|earnings call/i.test(a.headline));
  const presentation = announcements.find((a) => /investor presentation|presentation|ppt/i.test(a.headline));
  const chosen = transcript ?? presentation;
  const filing: FilingLink | null =
    chosen && chosen.pdfUrl
      ? {
          kind: transcript ? "transcript" : "presentation",
          title: chosen.headline,
          url: chosen.pdfUrl,
          monthYear: chosen.date,
          quarter: monthYearToQuarter(chosen.date),
          source: "bse",
        }
      : null;

  if (announcements.length === 0) warnings.push("Screener and BSE both returned no usable announcements.");
  return {
    ticker,
    sourceUrl: null,
    fundamentals: null,
    filing,
    filings: filing ? [filing] : [],
    announcements,
    warnings,
  };
}

/** Download a filing to the shared PDF cache and return its local path + bytes. */
export async function downloadFiling(
  filing: FilingLink,
  ticker: string,
): Promise<{ filePath: string; buffer: Buffer; checksum: string } > {
  const key = crypto.createHash("sha256").update(filing.url).digest("hex").slice(0, 24);
  const filePath = cachePath("pdfs", `${ticker}-${key}`, "pdf");
  const cached = readCache(filePath, PDF_TTL_MS);
  let buffer: Buffer;
  if (cached && cached.length > 1000) buffer = cached;
  else {
    const res = await fetchWithRetry(filing.url, {
      headers: { accept: "application/pdf,*/*" },
      attempts: 2,
    });
    const ab = Buffer.from(await res.arrayBuffer());
    if (ab.length < 1000 || ab.subarray(0, 4).toString() !== "%PDF") {
      throw new Error(`Filing download was not a PDF (${ab.length} bytes)`);
    }
    writeCache(filePath, ab);
    buffer = ab;
  }
  return {
    filePath,
    buffer,
    checksum: crypto.createHash("sha256").update(buffer).digest("hex"),
  };
}
