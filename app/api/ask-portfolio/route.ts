import { NextResponse } from "next/server";
import { z } from "zod";
import { answerPortfolioQuestion, type AskExtras } from "@/lib/portfolioAnswer";
import { isDatabaseUnavailable } from "@/lib/db";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const HoldingSchema = z.object({
  symbol: z.string().min(1).max(24),
  sector: z.string().max(80).optional(),
  currentValue: z.number().finite().nonnegative(),
  weightPct: z.number().finite().optional(),
  isEtf: z.boolean().optional(),
  pnl: z.number().finite().optional(),
  investedValue: z.number().finite().optional(),
  isin: z.string().max(24).optional(),
  qty: z.number().finite().nonnegative().optional(),
  avgPrice: z.number().finite().nonnegative().optional(),
  ltp: z.number().finite().nonnegative().optional(),
  qtyLongTerm: z.number().finite().nonnegative().nullable().optional(),
});

const HistoryItemSchema = z.object({
  question: z.string().max(500),
  intent: z.string().max(80).optional(),
  entities: z.array(z.string().max(24)).max(20).optional(),
  answer: z.string().max(4000).optional(),
  factsUsed: z.array(z.string().max(80)).max(30).optional(),
});

const ExtrasSchema = z
  .object({
    surveillance: z
      .array(
        z.object({
          symbol: z.string().max(24),
          isin: z.string().max(24).optional(),
          currentValue: z.number().finite(),
          weightPct: z.number().finite(),
          category: z.string().max(120),
          reason: z.enum(["ASM/GSM", "T2T series", "ASM/GSM + T2T"]),
        }),
      )
      .max(200)
      .optional(),
    ledger: z.unknown().optional(),
    ipo: z.unknown().optional(),
    contagion: z.unknown().optional(),
    health: z.unknown().optional(),
    history: z.array(HistoryItemSchema).max(20).optional(),
  })
  .optional();

const BodySchema = z.object({
  question: z.string().min(3).max(500),
  holdings: z.array(HoldingSchema).min(1).max(200),
  extras: ExtrasSchema,
});

export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "ask-portfolio",
    perMinute: 30,
    perDayIp: 300,
  });
  if (limited) return limited;
  let json: unknown;
  try {
    json = await readJsonBody(request, 512 * 1024);
  } catch (err) {
    if (isBodyTooLarge(err)) {
      return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
    }
    return NextResponse.json({ error: "Send JSON: {\"question\":\"...\",\"holdings\":[...]}" }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request.", detail: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const result = await answerPortfolioQuestion(
      parsed.data.question.trim(),
      parsed.data.holdings,
      parsed.data.extras as AskExtras | undefined,
    );
    if (result.status === "error") {
      return NextResponse.json(result, { status: 503 });
    }
    return NextResponse.json(result, {
      status: result.status === "refused" ? 403 : 200,
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        { status: "error", answer: "The brief cache is temporarily unavailable.", citations: [] },
        { status: 503 },
      );
    }
    console.error("ask-portfolio failed", err);
    return NextResponse.json(
      { status: "error", answer: "The portfolio question could not be answered.", citations: [] },
      { status: 500 },
    );
  }
}
