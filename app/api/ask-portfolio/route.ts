import { NextResponse } from "next/server";
import { z } from "zod";
import { answerPortfolioQuestion } from "@/lib/portfolioAnswer";
import { AllProvidersFailed } from "@/lib/llm";
import { isDatabaseUnavailable } from "@/lib/db";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { dailyBudgetResponse, enforceRateLimit, isDailyBudgetFailure } from "@/lib/rateLimit";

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
});

const BodySchema = z.object({
  question: z.string().min(3).max(500),
  holdings: z.array(HoldingSchema).min(1).max(200),
});

export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "ask-portfolio",
    perMinute: 15,
    perDayIp: 150,
    globalGroup: "llm",
    globalPerDay: 500,
  });
  if (limited) return limited;
  let json: unknown;
  try {
    json = await readJsonBody(request);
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
    const result = await answerPortfolioQuestion(parsed.data.question.trim(), parsed.data.holdings);
    if (result.status === "error") {
      if (isDailyBudgetFailure(result.detail)) return dailyBudgetResponse();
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
    if (isDailyBudgetFailure(err)) {
      return dailyBudgetResponse();
    }
    if (err instanceof AllProvidersFailed) {
      return NextResponse.json(
        {
          status: "error",
          answer: "All three model providers failed. Nothing is shown rather than an unverified answer.",
          citations: [],
        },
        { status: 502 },
      );
    }
    console.error("ask-portfolio failed", err);
    return NextResponse.json(
      { status: "error", answer: "The portfolio question could not be answered.", citations: [] },
      { status: 500 },
    );
  }
}
