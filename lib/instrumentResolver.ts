import { query } from "./db";

/**
 * Canonical instrument resolution by ISIN first, then NSE symbol.
 *
 * The exchange ETL (`etl/sync_scrip_master.py`) is the source of truth. Until
 * the first ETL run, `scripts/seed-instruments.ts` seeds the same table from the
 * committed NSE/BSE map, so resolution still works on a fresh clone.
 */

export interface InstrumentRow {
  isin: string;
  nseSymbol: string | null;
  bseScripCode: string | null;
  companyName: string | null;
  assetType: "EQUITY" | "ETF" | "OTHER";
  series: string | null;
  asmGsmFlag: boolean;
  asmGsmCategory: string | null;
}

interface RawRow {
  isin: string;
  nse_symbol: string | null;
  bse_scrip_code: string | null;
  company_name: string | null;
  asset_type: string;
  series: string | null;
  asm_gsm_flag: boolean;
  asm_gsm_category: string | null;
}

function map(row: RawRow): InstrumentRow {
  return {
    isin: row.isin,
    nseSymbol: row.nse_symbol,
    bseScripCode: row.bse_scrip_code,
    companyName: row.company_name,
    assetType: row.asset_type === "ETF" ? "ETF" : row.asset_type === "OTHER" ? "OTHER" : "EQUITY",
    series: row.series,
    asmGsmFlag: Boolean(row.asm_gsm_flag),
    asmGsmCategory: row.asm_gsm_category,
  };
}

const SELECT = `select isin, nse_symbol, bse_scrip_code, company_name, asset_type, series,
                       asm_gsm_flag, asm_gsm_category
                  from instruments`;

export async function instrumentByIsin(isin: string): Promise<InstrumentRow | null> {
  const rows = await query<RawRow>(`${SELECT} where isin = $1`, [isin.trim().toUpperCase()]);
  return rows[0] ? map(rows[0]) : null;
}

export async function instrumentBySymbol(symbol: string): Promise<InstrumentRow | null> {
  const clean = symbol.trim().toUpperCase().replace(/-(E|BE|BZ|EQ|N|SM|ST|XT)$/i, "");
  const rows = await query<RawRow>(
    `${SELECT} where upper(nse_symbol) = $1
      order by (asset_type = 'ETF') desc, (series = 'EQ') desc nulls last
      limit 1`,
    [clean],
  );
  return rows[0] ? map(rows[0]) : null;
}

/**
 * Resolve by ISIN first; fall back to the broker symbol (which may carry a
 * suffix such as GOLDIETF-E). Returns null rather than guessing.
 */
export async function resolveInstrument(input: {
  isin?: string | null;
  symbol?: string | null;
}): Promise<InstrumentRow | null> {
  const isin = input.isin?.trim().toUpperCase();
  if (isin && /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) {
    const byIsin = await instrumentByIsin(isin);
    if (byIsin) return byIsin;
  }
  const symbol = input.symbol?.trim();
  if (symbol) return instrumentBySymbol(symbol);
  return null;
}

export interface SurveillanceExposure {
  totalInr: number;
  totalPct: number;
  asmInr: number;
  asmPct: number;
  t2tInr: number;
  t2tPct: number;
  rows: Array<{
    symbol: string;
    isin: string;
    currentValue: number;
    weightPct: number;
    category: string;
    reason: "ASM/GSM" | "T2T series" | "ASM/GSM + T2T";
  }>;
}

/**
 * Deterministic surveillance exposure. A holding counts as surveillance-flagged
 * when the instrument master says ASM/GSM or its series is a trade-to-trade
 * series (BE/BZ/ST/XT). Percentages use total portfolio value as denominator.
 */
export function computeSurveillance(
  holdings: Array<{ symbol: string; isin: string; currentValue: number; weightPct: number }>,
  instruments: Map<string, InstrumentRow>,
): SurveillanceExposure {
  const totalInr = holdings.reduce((s, h) => s + h.currentValue, 0);
  const rows: SurveillanceExposure["rows"] = [];
  let asmInr = 0;
  let t2tInr = 0;

  for (const h of holdings) {
    const inst = instruments.get(h.isin) ?? instruments.get(h.symbol.toUpperCase());
    if (!inst) continue;
    const t2t = /^(BE|BZ|ST|XT)$/i.test(inst.series ?? "");
    const asm = inst.asmGsmFlag;
    if (!t2t && !asm) continue;
    const category = asm
      ? inst.asmGsmCategory ?? "ASM/GSM"
      : `T2T (${inst.series})`;
    if (asm) asmInr += h.currentValue;
    if (t2t) t2tInr += h.currentValue;
    rows.push({
      symbol: inst.nseSymbol ?? h.symbol,
      isin: inst.isin,
      currentValue: h.currentValue,
      weightPct: h.weightPct,
      category,
      reason: asm && t2t ? "ASM/GSM + T2T" : asm ? "ASM/GSM" : "T2T series",
    });
  }

  const flaggedInr = rows.reduce((s, r) => s + r.currentValue, 0);
  return {
    totalInr,
    totalPct: totalInr > 0 ? Math.round((flaggedInr / totalInr) * 10000) / 100 : 0,
    asmInr,
    asmPct: totalInr > 0 ? Math.round((asmInr / totalInr) * 10000) / 100 : 0,
    t2tInr,
    t2tPct: totalInr > 0 ? Math.round((t2tInr / totalInr) * 10000) / 100 : 0,
    rows: rows.sort((a, b) => b.currentValue - a.currentValue),
  };
}

/**
 * Normalised lookup keys for broker rows that print a company name instead of
 * an NSE symbol ("Reliance Industries Ltd." -> reliance industries limited /
 * reliance industries). Used only after ISIN and exact symbol resolution fail.
 */
function companyNameKeys(raw: string): string[] {
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!base) return [];
  const stripped = base
    .replace(/\s+(?:limited|ltd|private limited|pvt ltd|pvt limited|inc|corp|corporation|plc)$/i, "")
    .trim();
  const keys = new Set<string>();
  for (const root of [base, stripped]) {
    if (!root) continue;
    keys.add(root);
    keys.add(`${root} limited`);
    keys.add(`${root} ltd`);
  }
  return [...keys];
}

export async function instrumentsForHoldings(
  holdings: Array<{ isin?: string | null; symbol: string }>,
): Promise<Map<string, InstrumentRow>> {
  const isins = [...new Set(holdings.map((h) => h.isin?.toUpperCase()).filter(Boolean))] as string[];
  const symbols = [...new Set(holdings.map((h) => h.symbol.toUpperCase()))];
  const out = new Map<string, InstrumentRow>();

  const [isinRows, symbolRows] = await Promise.all([
    isins.length > 0
      ? query<RawRow>(`${SELECT} where isin = any($1::text[])`, [isins])
      : Promise.resolve([] as RawRow[]),
    symbols.length > 0
      ? query<RawRow>(`${SELECT} where upper(nse_symbol) = any($1::text[])`, [symbols])
      : Promise.resolve([] as RawRow[]),
  ]);

  for (const r of isinRows) out.set(r.isin, map(r));
  for (const r of symbolRows) {
    const key = (r.nse_symbol ?? "").toUpperCase();
    if (key && !out.has(key)) out.set(key, map(r));
  }

  // Broker exports that print only "Reliance Industries Limited" (no ticker)
  // still resolve to RELIANCE through the instrument master's company_name.
  const needName = new Set<string>();
  for (const h of holdings) {
    const sym = h.symbol.toUpperCase();
    const byIsin = h.isin ? out.has(h.isin.toUpperCase()) : false;
    if (!byIsin && !out.has(sym) && !out.has(stripBrokerSuffix(sym))) needName.add(sym);
  }
  const lookupKeys = [...new Set([...needName].flatMap(companyNameKeys))];
  if (lookupKeys.length > 0) {
    const nameRows = await query<RawRow>(
      `${SELECT}
        where btrim(regexp_replace(lower(company_name), '[^a-z0-9]+', ' ', 'g')) = any($1::text[])`,
      [lookupKeys],
    );
    const byName = new Map<string, InstrumentRow>();
    for (const r of nameRows) {
      const inst = map(r);
      for (const key of companyNameKeys(inst.companyName ?? "")) {
        if (!byName.has(key)) byName.set(key, inst);
      }
    }
    for (const sym of needName) {
      for (const key of companyNameKeys(sym)) {
        const hit = byName.get(key);
        if (hit) {
          out.set(sym, hit);
          break;
        }
      }
    }
  }

  return out;
}

/** Broker export suffixes such as `GOLDIETF-E` or `TCS-BE`. */
export function stripBrokerSuffix(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/-(E|BE|BZ|EQ|N|SM|ST|XT)$/i, "");
}

/**
 * Resolve every holding by ISIN first, then by cleaned symbol, and return the
 * canonical symbol/ISIN plus the instrument map used for surveillance.
 *
 * A broker row for `GOLDIETF-E` therefore becomes `GOLDIETF`, and an ISIN that
 * appears in the master wins over a symbol that was renamed on the exchange.
 */
export function resolveHoldings<T extends { symbol: string; isin?: string | null }>(
  holdings: T[],
  instruments: Map<string, InstrumentRow>,
): { holdings: Array<T & { symbol: string; isin: string; instrument: InstrumentRow | null }>; missing: string[] } {
  const missing: string[] = [];
  const resolved = holdings.map((holding) => {
    const byIsin = holding.isin ? instruments.get(holding.isin.toUpperCase()) ?? null : null;
    const bySymbol = instruments.get(holding.symbol.toUpperCase()) ?? null;
    const byClean = instruments.get(stripBrokerSuffix(holding.symbol)) ?? null;
    const instrument = byIsin ?? byClean ?? bySymbol;
    if (!instrument) {
      missing.push(holding.symbol);
      return {
        ...holding,
        symbol: stripBrokerSuffix(holding.symbol),
        isin: holding.isin ?? "",
        instrument: null,
      };
    }
    return {
      ...holding,
      symbol: instrument.nseSymbol ?? stripBrokerSuffix(holding.symbol),
      isin: instrument.isin,
      instrument,
    };
  });
  return { holdings: resolved, missing };
}
