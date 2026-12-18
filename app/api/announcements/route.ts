import { NextResponse } from "next/server";
import { z } from "zod";
import { isAnnouncementWindow, loadAnnouncements } from "@/lib/announcements";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BodySchema = z.object({
  holdings: z
    .array(
      z.object({
        symbol: z.string().trim().min(1).max(40),
        isin: z.string().trim().max(24).optional().nullable(),
        isEtf: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(500),
  days: z.number().int().optional(),
});

/**
 * POST /api/announcements — official BSE corporate disclosures for the equity
 * holdings, classified deterministically and cached for 30 minutes per scrip.
 *
 * The route never falls back to sample text. If every source fails it returns
 * an empty feed plus the reason for each scrip so the UI can be honest.
 */
export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "announcements",
    perMinute: 30,
    perDayIp: 200,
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
    return NextResponse.json({ error: "Send JSON: {\"holdings\":[...]}" }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid holdings payload.", detail: parsed.error.issues[0]?.message },
      { status: 400 },
    );
  }

  const days = parsed.data.days ?? 30;
  if (!isAnnouncementWindow(days)) {
    return NextResponse.json({ error: "days must be 7, 30 or 90." }, { status: 400 });
  }

  try {
    const result = await loadAnnouncements(parsed.data.holdings, days);
    return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      {
        status: "error",
        error: "ANNOUNCEMENTS_FAILED",
        message: err instanceof Error ? err.message : "The announcements feed could not be loaded.",
      },
      { status: 500 },
    );
  }
}
