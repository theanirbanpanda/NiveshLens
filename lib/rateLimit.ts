import { createHash } from "node:crypto";
import { query } from "./db";

/**
 * Public endpoint protection.
 *
 * Two layers, both shared across serverless instances through Postgres when it
 * is reachable:
 *   1. Per-IP request limits (minute + day) for every expensive public route,
 *      so one loop cannot exhaust model quotas or tie up functions.
 *   2. A daily LLM call budget enforced at the provider boundary, so even
 *      distributed traffic (or an expensive on-demand indexing burst) stops at
 *      a predictable number of model calls and degrades honestly after that.
 *
 * If the database is temporarily unavailable, the same counters fall back to
 * this process's memory. That keeps the site protected per warm instance rather
 * than failing open entirely. IPs are hashed before storage; raw addresses are
 * never written.
 */

export interface RateLimitPolicy {
  scope: string;
  perMinute: number;
  perDayIp: number;
  /** Shared daily request cap across every route in the same group (e.g. "llm"). */
  globalGroup?: string;
  globalPerDay?: number;
}

interface Bucket {
  key: string;
  limit: number;
  windowMs: number;
  windowStartMs: number;
}

interface RateLimitState {
  tableReady: boolean;
  tableCheckedAt: number;
  ensurePromise: Promise<boolean> | null;
  memory: Map<string, { count: number; resetAt: number }>;
}

const globalForLimit = globalThis as unknown as { __nlRateLimit?: RateLimitState };

function state(): RateLimitState {
  if (!globalForLimit.__nlRateLimit) {
    globalForLimit.__nlRateLimit = {
      tableReady: false,
      tableCheckedAt: 0,
      ensurePromise: null,
      memory: new Map(),
    };
  }
  return globalForLimit.__nlRateLimit;
}

async function ensureTable(): Promise<boolean> {
  const s = state();
  if (s.tableReady) return true;
  if (s.ensurePromise) return s.ensurePromise;
  if (s.tableCheckedAt && Date.now() - s.tableCheckedAt < 60_000) return false;
  s.ensurePromise = (async () => {
    try {
      await query(
        `create table if not exists api_rate_limits (
           bucket text primary key,
           window_start timestamptz not null default now(),
           count integer not null default 0,
           updated_at timestamptz not null default now()
         )`,
      );
      // Best-effort retention: cold starts occasionally prune old buckets.
      await query(
        `delete from api_rate_limits where updated_at < now() - interval '3 days'`,
      ).catch(() => undefined);
      s.tableReady = true;
      return true;
    } catch {
      s.tableCheckedAt = Date.now();
      return false;
    } finally {
      s.ensurePromise = null;
    }
  })();
  return s.ensurePromise;
}

function bumpMemory(buckets: Bucket[]): Map<string, number> {
  const s = state();
  const now = Date.now();
  const counts = new Map<string, number>();
  for (const b of buckets) {
    const existing = s.memory.get(b.key);
    if (!existing || existing.resetAt <= now) {
      const next = { count: 1, resetAt: now + b.windowMs };
      s.memory.set(b.key, next);
      counts.set(b.key, next.count);
    } else {
      existing.count += 1;
      counts.set(b.key, existing.count);
    }
  }
  if (s.memory.size > 5_000) {
    for (const [key, value] of s.memory) {
      if (value.resetAt <= now) s.memory.delete(key);
    }
  }
  // Hard cap so a degraded-DB traffic spike cannot grow this Map without bound.
  if (s.memory.size > 10_000) {
    let excess = s.memory.size - 5_000;
    for (const key of s.memory.keys()) {
      if (excess-- <= 0) break;
      s.memory.delete(key);
    }
  }
  return counts;
}

async function bump(buckets: Bucket[]): Promise<Map<string, number>> {
  if (buckets.length === 0) return new Map();
  if (await ensureTable()) {
    try {
      const keys = buckets.map((b) => b.key);
      const starts = buckets.map((b) => new Date(b.windowStartMs).toISOString());
      const rows = await query<{ bucket: string; count: number }>(
        `insert into api_rate_limits (bucket, window_start, count, updated_at)
         select u.bucket, u.window_start, 1, now()
           from unnest($1::text[], $2::timestamptz[]) as u(bucket, window_start)
         on conflict (bucket) do update
           set count = api_rate_limits.count + 1,
               updated_at = now()
         returning bucket, count`,
        [keys, starts],
      );
      return new Map(rows.map((r) => [r.bucket, Number(r.count)]));
    } catch {
      // Fall through to the per-instance counter.
      state().tableCheckedAt = Date.now();
      state().tableReady = false;
    }
  }
  return bumpMemory(buckets);
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return (
    request.headers.get("x-real-ip") ??
    request.headers.get("cf-connecting-ip") ??
    "unknown"
  ).trim();
}

function hashIp(ip: string): string {
  return createHash("sha256").update(ip).digest("hex").slice(0, 16);
}

function istDay(now: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(now));
}

const LIMIT_WINDOW_MS = 60_000;
const DAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60_000;

/** Epoch ms of the most recent midnight IST, matching the IST calendar day key. */
function istDayStart(now: number): number {
  return Math.floor((now + IST_OFFSET_MS) / DAY_WINDOW_MS) * DAY_WINDOW_MS - IST_OFFSET_MS;
}

function rateLimitBuckets(request: Request, policy: RateLimitPolicy): Bucket[] {
  const now = Date.now();
  const minuteStart = Math.floor(now / LIMIT_WINDOW_MS) * LIMIT_WINDOW_MS;
  const day = istDay(now);
  const dayStart = istDayStart(now);
  const ipHash = hashIp(clientIp(request));
  const buckets: Bucket[] = [
    {
      key: `${policy.scope}:ip:${ipHash}:m:${minuteStart}`,
      limit: policy.perMinute,
      windowMs: LIMIT_WINDOW_MS,
      windowStartMs: minuteStart,
    },
    {
      key: `${policy.scope}:ip:${ipHash}:d:${day}`,
      limit: policy.perDayIp,
      windowMs: DAY_WINDOW_MS,
      windowStartMs: dayStart,
    },
  ];
  if (policy.globalPerDay) {
    const group = policy.globalGroup ?? policy.scope;
    buckets.push({
      key: `${group}:global:d:${day}`,
      limit: policy.globalPerDay,
      windowMs: DAY_WINDOW_MS,
      windowStartMs: dayStart,
    });
  }
  return buckets;
}

/**
 * Returns a ready-to-send 429 Response when the caller is over a limit, or
 * null when the request may proceed.
 */
export async function enforceRateLimit(
  request: Request,
  policy: RateLimitPolicy,
): Promise<Response | null> {
  if (process.env.RATE_LIMIT_DISABLED === "1") return null;
  const buckets = rateLimitBuckets(request, policy);
  const counts = await bump(buckets);
  const over = buckets.find((b) => (counts.get(b.key) ?? 0) > b.limit);
  if (!over) return null;

  const isMinute = over.windowMs === LIMIT_WINDOW_MS;
  const retryAfter = isMinute
    ? Math.max(1, Math.ceil((over.windowStartMs + over.windowMs - Date.now()) / 1000))
    : Math.max(60, Math.ceil((over.windowStartMs + over.windowMs - Date.now()) / 1000));
  const message = isMinute
    ? "Too many requests from this connection. Retry in a moment."
    : "The daily request limit for this feature has been reached. Try again tomorrow.";
  return new Response(
    JSON.stringify({
      error: "RATE_LIMITED",
      message,
      retryAfterSeconds: retryAfter,
    }),
    {
      status: 429,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": String(retryAfter),
      },
    },
  );
}

export class DailyBudgetExceededError extends Error {
  readonly scope: string;
  constructor(scope: string) {
    super(`daily_llm_budget_exceeded:${scope}`);
    this.name = "DailyBudgetExceededError";
    this.scope = scope;
  }
}

function numberEnv(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

const DEFAULT_MODEL_DAILY_CAP = 800;
const DEFAULT_PROVIDER_CAPS: Record<string, number> = {
  openrouter: 40,
  groq: 500,
  gemini: 500,
  cloudflare: 500,
};

/**
 * Shared daily call budget checked immediately before a provider request.
 * Only active in deployed environments (Vercel) or when explicitly enabled, so
 * local checks and batch scripts are not surprising. Batch ETL outside Vercel
 * uses its own credentials and is unaffected.
 */
export async function consumeModelBudget(provider: string): Promise<void> {
  if (
    process.env.LLM_BUDGET_DISABLED === "1" ||
    (!process.env.VERCEL && process.env.LLM_BUDGET_ENFORCE !== "1")
  ) {
    return;
  }
  const now = Date.now();
  const day = istDay(now);
  const dayStart = istDayStart(now);
  const globalCap = numberEnv("LLM_DAILY_CALL_CAP", DEFAULT_MODEL_DAILY_CAP);
  const providerKey = provider.toLowerCase();
  const providerCap = numberEnv(
    `LLM_DAILY_CALL_CAP_${providerKey.toUpperCase()}`,
    DEFAULT_PROVIDER_CAPS[providerKey] ?? globalCap,
  );
  const buckets: Bucket[] = [
    {
      key: `llm:global:d:${day}`,
      limit: globalCap,
      windowMs: DAY_WINDOW_MS,
      windowStartMs: dayStart,
    },
    {
      key: `llm:provider:${providerKey}:d:${day}`,
      limit: providerCap,
      windowMs: DAY_WINDOW_MS,
      windowStartMs: dayStart,
    },
  ];
  const counts = await bump(buckets);
  if (counts.get(buckets[0].key)! > globalCap) {
    throw new DailyBudgetExceededError("global");
  }
  if (counts.get(buckets[1].key)! > providerCap) {
    throw new DailyBudgetExceededError(providerKey);
  }
}

export const DAILY_BUDGET_MESSAGE =
  "The daily model-call budget has been reached, so new model answers are paused until midnight IST. Cached briefs and deterministic portfolio figures remain available.";

/** Detects a daily budget stop whether it arrived as an Error, a failure list or text. */
export function isDailyBudgetFailure(value: unknown): boolean {
  if (value instanceof DailyBudgetExceededError) return true;
  if (value && typeof value === "object") {
    const failures = (value as { failures?: unknown }).failures;
    if (
      Array.isArray(failures) &&
      failures.some(
        (f) =>
          f &&
          typeof f === "object" &&
          typeof (f as { reason?: unknown }).reason === "string" &&
          (f as { reason: string }).reason.includes("daily_llm_budget_exceeded"),
      )
    ) {
      return true;
    }
  }
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : "";
  return text.includes("daily_llm_budget_exceeded");
}

export function dailyBudgetResponse(): Response {
  const now = Date.now();
  const retryAfter = Math.max(1, Math.ceil((istDayStart(now) + DAY_WINDOW_MS - now) / 1000));
  return new Response(
    JSON.stringify({
      error: "DAILY_BUDGET_EXCEEDED",
      message: DAILY_BUDGET_MESSAGE,
      retryAfterSeconds: retryAfter,
    }),
    {
      status: 429,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": String(retryAfter),
      },
    },
  );
}
