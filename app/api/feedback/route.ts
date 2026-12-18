import { NextResponse } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({
  ticker: z.string().min(1).max(20),
  quarter: z.string().max(20).optional(),
  helpful: z.boolean(),
  note: z.string().max(500).optional(),
  pageNumber: z.number().int().min(1).max(500).optional(),
});

export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "feedback",
    perMinute: 10,
    perDayIp: 100,
    globalGroup: "compute",
    globalPerDay: 3000,
  });
  if (limited) return limited;
  let json: unknown;
  try {
    json = await readJsonBody(request);
  } catch (err) {
    if (isBodyTooLarge(err)) {
      return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
    }
    return NextResponse.json({ error: "Send JSON feedback." }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid feedback.", detail: parsed.error.flatten() }, { status: 400 });
  }

  try {
    await query(
      `insert into user_feedback (ticker, quarter, helpful, note, page_number)
       values ($1,$2,$3,$4,$5)`,
      [
        parsed.data.ticker.toUpperCase(),
        parsed.data.quarter ?? null,
        parsed.data.helpful,
        parsed.data.note?.trim() || null,
        parsed.data.pageNumber ?? null,
      ],
    );
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "FEEDBACK_UNAVAILABLE", message: "Feedback could not be stored right now." },
      { status: 503 },
    );
  }
}
