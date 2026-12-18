import { NextResponse } from "next/server";
import { askPortfolioQuestion } from "@/lib/agents";
import { AllProvidersFailed } from "@/lib/llm";
import { isDatabaseUnavailable } from "@/lib/db";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { dailyBudgetResponse, enforceRateLimit, isDailyBudgetFailure } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "ask",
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
    return NextResponse.json({ error: "Send JSON: {\"ticker\":\"...\",\"question\":\"...\"}" }, { status: 400 });
  }
  const body = (json && typeof json === "object" ? json : {}) as { ticker?: unknown; question?: unknown };

  const ticker = typeof body.ticker === "string" ? body.ticker.trim().toUpperCase() : "";
  const question = typeof body.question === "string" ? body.question.trim() : "";

  if (!/^[A-Z0-9&-]{1,20}$/.test(ticker)) {
    return NextResponse.json({ error: "A valid NSE ticker is required." }, { status: 400 });
  }
  if (question.length < 3) {
    return NextResponse.json({ error: "Ask a question of at least 3 characters." }, { status: 400 });
  }
  if (question.length > 500) {
    return NextResponse.json({ error: "Keep the question under 500 characters." }, { status: 400 });
  }

  try {
    const result = await askPortfolioQuestion(ticker, question);
    if (result.status === "error") {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message: "The transcript database is temporarily unavailable, so this answer is withheld. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    const status =
      result.status === "not_indexed" ? 404 : result.status === "refused" ? 403 : 200;
    return NextResponse.json(result, { status });
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message: "The transcript database is temporarily unavailable. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    if (isDailyBudgetFailure(err)) {
      return dailyBudgetResponse();
    }
    if (err instanceof AllProvidersFailed) {
      return NextResponse.json(
        {
          error: "PROVIDERS_UNAVAILABLE",
          message:
            "All three model providers failed or returned invalid JSON. Nothing is shown rather than an unverified answer.",
        },
        { status: 502 },
      );
    }
    console.error("ask failed", err);
    return NextResponse.json({ error: "ASK_FAILED", message: "The question could not be answered." }, { status: 500 });
  }
}
