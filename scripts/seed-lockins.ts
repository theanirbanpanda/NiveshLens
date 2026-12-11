import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../lib/env";
import { pool, query } from "../lib/db";
import { addDays, computeOverhang, previousTradingDay, type LockinEventInput } from "../lib/reg32Lockin";

/**
 * Seed exchange-notice lock-ins and print the overhang maths.
 *
 *   npx tsx scripts/seed-lockins.ts
 *
 * The JSON files in data/lockins are transcriptions of the exchange circular,
 * with the circular URL recorded. Nothing here is estimated: rows are marked
 * `exchange_notice`. The `sebi_t3_estimate` path is used only when a company has
 * a listing date but no circular, and the UI badges it as an estimate.
 */

interface LockinFile {
  sourceUrl: string;
  ticker: string;
  isin: string;
  listingDate: string;
  totalShares: number;
  tranches: Array<{
    unlockDate: string;
    unlockType: string;
    unlockingShares: number;
    note?: string;
  }>;
}

async function latestClose(isin: string): Promise<number | null> {
  const rows = await query<{ close: string }>(
    `select close::text as close from eod_prices
      where isin = $1 and close is not null
      order by trade_date desc limit 1`,
    [isin],
  );
  const n = rows[0]?.close === undefined ? null : Number(rows[0].close);
  return n !== null && Number.isFinite(n) ? n : null;
}

/** Average daily volume over the latest 20 sessions with a volume print. */
async function adv20d(isin: string): Promise<{ adv: number | null; sessions: number }> {
  const rows = await query<{ volume: string; trade_date: string }>(
    `select volume::text as volume, trade_date::text as trade_date
       from eod_prices
      where isin = $1 and volume is not null and volume > 0
      order by trade_date desc
      limit 20`,
    [isin],
  );
  if (rows.length === 0) return { adv: null, sessions: 0 };
  const total = rows.reduce((s, r) => s + Number(r.volume), 0);
  return { adv: total / rows.length, sessions: rows.length };
}

async function main() {
  loadEnv();
  const dir = path.join(process.cwd(), "data", "lockins");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  if (files.length === 0) {
    console.log("No lock-in circulars in data/lockins; nothing to seed.");
    return;
  }

  const asOf = new Date().toISOString().slice(0, 10);
  for (const name of files) {
    const file = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as LockinFile;
    const events: LockinEventInput[] = file.tranches.map((t) => ({
      isin: file.isin,
      listingDate: file.listingDate,
      unlockDate: t.unlockDate,
      unlockType: t.unlockType as LockinEventInput["unlockType"],
      unlockingShares: t.unlockingShares,
      equityPct: round4((t.unlockingShares / file.totalShares) * 100),
      dateSource: "exchange_notice",
      sourceNote: t.note ?? null,
      sourceUrl: file.sourceUrl,
    }));

    // Prove the schedule is internally consistent before writing: every
    // tranche must be on/after allotment, and the sum must not exceed the
    // issued share count.
    const allotment = previousTradingDay(file.listingDate);
    const badDate = events.filter((e) => e.unlockDate < allotment);
    const lockedTotal = events.reduce((s, e) => s + (e.unlockingShares ?? 0), 0);
    if (badDate.length > 0) {
      console.log(`${file.ticker}: refused; ${badDate.length} tranche(s) predate allotment ${allotment}.`);
      continue;
    }
    if (lockedTotal > file.totalShares) {
      console.log(`${file.ticker}: refused; locked ${lockedTotal} exceeds issued ${file.totalShares}.`);
      continue;
    }

    for (const event of events) {
      await query(
        `insert into ipo_lockins
           (isin, listing_date, unlock_date, unlock_type, unlocking_shares,
            equity_pct, date_source, source_note, source_url, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
         on conflict (isin, unlock_date, unlock_type) do update set
           listing_date = excluded.listing_date,
           unlocking_shares = excluded.unlocking_shares,
           equity_pct = excluded.equity_pct,
           date_source = excluded.date_source,
           source_note = excluded.source_note,
           source_url = excluded.source_url,
           updated_at = now()`,
        [
          event.isin,
          event.listingDate,
          event.unlockDate,
          event.unlockType,
          event.unlockingShares,
          event.equityPct,
          event.dateSource,
          event.sourceNote ?? null,
          event.sourceUrl ?? null,
        ],
      );
    }

    const price = await latestClose(file.isin);
    const adv = await adv20d(file.isin);
    const summary = computeOverhang({
      events,
      asOf,
      priceByIsin: new Map([[file.isin, price]]),
      adv20dByIsin: new Map([[file.isin, adv.adv]]),
      portfolioValue: 0,
      valueByIsin: new Map(),
    });

    console.log(`\n${file.ticker} · ${events.length} exchange-notice tranches · locked ${lockedTotal.toLocaleString("en-IN")} / ${file.totalShares.toLocaleString("en-IN")} (${round4((lockedTotal / file.totalShares) * 100)}%)`);
    console.log(`  as of ${asOf} · close ${price ?? "—"} · ADV ${adv.adv === null ? "—" : Math.round(adv.adv).toLocaleString("en-IN")} over ${adv.sessions} session(s)`);
    for (const event of summary.events) {
      console.log(
        `  ${event.unlockDate} ${event.unlockType.padEnd(22)} ${Number(event.unlockingShares).toLocaleString("en-IN").padStart(14)} sh · ${event.equityPct?.toFixed(3) ?? "—"}% · ${event.status.padEnd(8)} · overhang ${event.overhangTradingDays === null ? "—" : `${event.overhangTradingDays.toFixed(2)} days`}`,
      );
    }
  }

  await pool().end();
}

function round4(n: number): number {
  return Math.round((n + Math.sign(n) * 1e-9) * 10_000) / 10_000;
}

main().catch(async (err) => {
  console.error(err);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
