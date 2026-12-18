import { GoogleGenerativeAI } from "@google/generative-ai";
import OpenAI from "openai";
import { z } from "zod";
import { requireEnv } from "./env";
import { query } from "./db";
import { scrubPII } from "./piiScrubber";
import { runAfterResponse } from "./background";
import { consumeModelBudget } from "./rateLimit";

/**
 * Privacy-aware 4-tier LLM router with circuit breakers.
 *
 *   Tier 1   Gemini flash-lite          offline / public-filing batch only
 *   Tier 2A  Groq gpt-oss-120b          interactive primary (prompt-cached)
 *   Tier 2B  Cloudflare gemma-4-26b     privacy-safe, no-training backup
 *   Tier 4   OpenRouter :free           emergency overflow (1 retry max)
 *   Tier 5   deterministic cache        { degraded: true, mode: "cached_deterministic" }
 *
 * There is no mock provider and no canned answer anywhere in this file. If a
 * provider's credentials are absent it is skipped with an explicit reason, and
 * if every provider fails the caller gets a structured degraded result instead
 * of invented text.
 */

export type Provider = "gemini" | "groq" | "cloudflare" | "openrouter";

export type PrivacyRoute = "public_filing" | "interactive" | "personal";

export interface ModelHop {
  tier: 1 | 2 | 4;
  provider: Provider;
  model: string;
  privacy: string;
}

export const MODEL_CHAIN: readonly ModelHop[] = [
  {
    tier: 1,
    provider: "gemini",
    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    privacy: "public filings only; never user PII",
  },
  {
    tier: 2,
    provider: "groq",
    model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
    privacy: "interactive primary",
  },
  {
    tier: 2,
    provider: "cloudflare",
    model: process.env.CLOUDFLARE_AI_MODEL || "@cf/google/gemma-4-26b-a4b-it",
    privacy: "no-training commitment; personal-context synthesis",
  },
  {
    tier: 4,
    provider: "openrouter",
    model: process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free",
    privacy: "emergency overflow; single retry",
  },
] as const;

const timeoutMs = () => Number(process.env.LLM_TIMEOUT_MS ?? 18_000);
const DEFAULT_MAX_OUTPUT = 2048;
const INTERACTIVE_MAX_OUTPUT = 450;

const inrPerUsd = () => Number(process.env.INR_PER_USD ?? 88.5);
const usdToInr = (usd: number) => Math.round(usd * inrPerUsd() * 10000) / 10000;

const PRICING: Record<string, { input: number; output: number }> = {
  "gemini-3.5-flash-lite": { input: 0, output: 0 },
  "openai/gpt-oss-120b": { input: 0, output: 0 },
  "@cf/google/gemma-4-26b-a4b-it": { input: 0, output: 0 },
  "nvidia/nemotron-3-ultra-550b-a55b:free": { input: 0, output: 0 },
};

const PROJECTED_PRICING: Record<string, { input: number; output: number }> = {
  "gemini-3.5-flash-lite": {
    input: Number(process.env.PROD_GEMINI_INPUT_USD ?? 0.1),
    output: Number(process.env.PROD_GEMINI_OUTPUT_USD ?? 0.4),
  },
  "openai/gpt-oss-120b": {
    input: Number(process.env.PROD_GROQ_INPUT_USD ?? 0.15),
    output: Number(process.env.PROD_GROQ_OUTPUT_USD ?? 0.75),
  },
  "@cf/google/gemma-4-26b-a4b-it": {
    input: Number(process.env.PROD_CLOUDFLARE_INPUT_USD ?? 0.05),
    output: Number(process.env.PROD_CLOUDFLARE_OUTPUT_USD ?? 0.2),
  },
  "nvidia/nemotron-3-ultra-550b-a55b:free": {
    input: Number(process.env.PROD_OPENROUTER_INPUT_USD ?? 0.2),
    output: Number(process.env.PROD_OPENROUTER_OUTPUT_USD ?? 0.6),
  },
};

export function tokenCostInr(
  model: string,
  tokensIn: number,
  tokensOut: number,
  table: "actual" | "projected" = "projected",
): number {
  const prices = (table === "actual" ? PRICING : PROJECTED_PRICING)[model];
  if (!prices) return 0;
  const usd = (tokensIn / 1e6) * prices.input + (tokensOut / 1e6) * prices.output;
  return usdToInr(usd);
}

export interface LLMResult<T> {
  data: T;
  provider: Provider;
  model: string;
  tier: number;
  fallbackHop: number;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  estCostInr: number;
  estProdCostInr: number;
  piiRedactions: Record<string, number>;
  verifierStatus?: string;
}

/**
 * Strip account identifiers from provider messages before they are written to
 * telemetry, JSON artefacts or an API response. Provider errors are the one
 * place a key fragment or Groq organisation id can leak into a public report.
 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\borg_[A-Za-z0-9]+/g, "org_[redacted]"],
  [/\bAIza[0-9A-Za-z_-]{8,}/g, "AIza[redacted]"],
  [/\bgsk_[0-9A-Za-z_-]{8,}/g, "gsk_[redacted]"],
  [/\bsk-[0-9A-Za-z_-]{8,}/g, "sk-[redacted]"],
  [/\bllx-[0-9A-Za-z_-]{8,}/g, "llx-[redacted]"],
  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]"],
];

export function sanitizeErrorText(message: string): string {
  let out = message;
  for (const [re, replacement] of SECRET_PATTERNS) out = out.replace(re, replacement);
  return out;
}

export interface DegradedResult {
  degraded: true;
  mode: "cached_deterministic";
  failures: Array<{ provider: string; model: string; reason: string; latencyMs: number }>;
}

export function degradedResult(failures: DegradedResult["failures"]): DegradedResult {
  return { degraded: true, mode: "cached_deterministic", failures };
}

export class AllProvidersFailed extends Error {
  constructor(readonly failures: Array<{ provider: string; model: string; reason: string; latencyMs: number }>) {
    super(
      "All model providers failed validation or were unavailable: " +
        failures.map((f) => `${f.provider}:${sanitizeErrorText(f.reason)}`).join(" | "),
    );
    this.name = "AllProvidersFailed";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─────────────────────────────────────────────────────────────────────────────
// Circuit breakers
// ─────────────────────────────────────────────────────────────────────────────
interface Breaker {
  consecutive: number;
  openUntil: number;
  lastReason?: string;
}

const breakers = new Map<Provider, Breaker>();
const BREAKER_THRESHOLD = () => Number(process.env.LLM_BREAKER_THRESHOLD ?? 2);
const BREAKER_COOLDOWN_MS = () => Number(process.env.LLM_BREAKER_COOLDOWN_MS ?? 60_000);

function breakerFor(provider: Provider): Breaker {
  let b = breakers.get(provider);
  if (!b) {
    b = { consecutive: 0, openUntil: 0 };
    breakers.set(provider, b);
  }
  return b;
}

function isBreakerOpen(provider: Provider): boolean {
  const b = breakerFor(provider);
  return b.openUntil > Date.now();
}

function trip(provider: Provider, reason: string): void {
  const b = breakerFor(provider);
  b.consecutive += 1;
  b.lastReason = reason.slice(0, 200);
  if (b.consecutive >= BREAKER_THRESHOLD()) {
    b.openUntil = Date.now() + BREAKER_COOLDOWN_MS();
  }
}

function resetBreaker(provider: Provider): void {
  const b = breakerFor(provider);
  b.consecutive = 0;
  b.openUntil = 0;
  b.lastReason = undefined;
}

/** Test/incident hook: force a provider to fail with a 429-shaped error. */
function forcedFailure(provider: Provider): boolean {
  return (process.env.LLM_FORCE_FAIL ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .includes(provider);
}

export function breakerSnapshot(): Record<string, { open: boolean; consecutive: number; lastReason?: string; retryInMs: number }> {
  const out: Record<string, { open: boolean; consecutive: number; lastReason?: string; retryInMs: number }> = {};
  for (const [provider, b] of breakers) {
    out[provider] = {
      open: b.openUntil > Date.now(),
      consecutive: b.consecutive,
      lastReason: b.lastReason,
      retryInMs: Math.max(0, b.openUntil - Date.now()),
    };
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// JSON + schema helpers
// ─────────────────────────────────────────────────────────────────────────────
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  if (start === -1) throw new Error("no JSON in completion");
  const opener = candidate[start];
  const closer = opener === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === opener) depth++;
    else if (ch === closer) {
      depth--;
      if (depth === 0) return JSON.parse(candidate.slice(start, i + 1));
    }
  }
  throw new Error("unterminated JSON in completion");
}

function sanitizeGeminiSchema(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return { type: "string" };
  const node = value as Record<string, unknown>;
  const union = Array.isArray(node.anyOf)
    ? (node.anyOf as unknown[])
    : Array.isArray(node.oneOf)
      ? (node.oneOf as unknown[])
      : null;
  if (union) {
    const nonNull = union.filter(
      (branch) => !(branch && typeof branch === "object" && (branch as { type?: unknown }).type === "null"),
    );
    const nullable = nonNull.length !== union.length;
    if (nonNull.length === 1) {
      const inner = sanitizeGeminiSchema(nonNull[0]);
      if (nullable) inner.nullable = true;
      return inner;
    }
    const mapped = nonNull.map((branch) => sanitizeGeminiSchema(branch));
    const allEnums = mapped.length > 0 && mapped.every((m) => Array.isArray(m.enum));
    const enumTypes = new Set(mapped.map((m) => String(m.type ?? "string")));
    if (allEnums && enumTypes.size === 1) {
      return {
        type: mapped[0].type,
        enum: mapped.flatMap((m) => m.enum as unknown[]),
        ...(nullable ? { nullable: true } : {}),
      };
    }
    const consts = nonNull
      .map((branch) =>
        branch && typeof branch === "object"
          ? (branch as { const?: unknown }).const
          : undefined,
      )
      .filter((v): v is string | number => typeof v === "string" || typeof v === "number");
    if (consts.length === nonNull.length && consts.length > 0) {
      const allNumbers = consts.every((v) => typeof v === "number");
      return {
        type: allNumbers ? "number" : "string",
        enum: consts,
        ...(nullable ? { nullable: true } : {}),
      };
    }
    const first = mapped[0] ?? { type: "string" };
    return { ...first, ...(nullable ? { nullable: true } : {}) };
  }

  if (node.const !== undefined) {
    const constant = node.const;
    if (typeof constant === "number") return { type: "number", enum: [constant] };
    return { type: "string", enum: [String(constant)] };
  }
  if (Array.isArray(node.type)) {
    const nonNullTypes = (node.type as unknown[]).filter((t) => t !== "null");
    const nullable = nonNullTypes.length !== (node.type as unknown[]).length;
    const out = sanitizeGeminiSchema({ ...node, type: nonNullTypes[0] ?? "string" });
    if (nullable) out.nullable = true;
    return out;
  }
  if (Array.isArray(node.enum)) {
    const values = node.enum as unknown[];
    const allNumbers = values.every((v) => typeof v === "number");
    return {
      type: allNumbers ? "number" : "string",
      enum: allNumbers ? values : values.map((v) => String(v)),
      ...(node.nullable === true ? { nullable: true } : {}),
    };
  }

  const type = typeof node.type === "string" ? node.type : "string";
  let out: Record<string, unknown>;
  if (type === "object") {
    const properties: Record<string, unknown> = {};
    const rawProps = node.properties;
    if (rawProps && typeof rawProps === "object") {
      for (const [key, val] of Object.entries(rawProps as Record<string, unknown>)) {
        properties[key] = sanitizeGeminiSchema(val);
      }
    }
    const required = Array.isArray(node.required)
      ? (node.required as unknown[]).filter((k): k is string => typeof k === "string")
      : [];
    out = { type: "object", properties, required };
  } else if (type === "array") {
    out = { type: "array", items: sanitizeGeminiSchema(node.items) };
  } else if (type === "number" || type === "integer") {
    out = { type: "number" };
    if (typeof node.minimum === "number") out.minimum = node.minimum;
    if (typeof node.maximum === "number") out.maximum = node.maximum;
  } else if (type === "boolean") {
    out = { type: "boolean" };
  } else {
    out = { type: "string" };
  }
  if (typeof node.description === "string") out.description = node.description;
  if (node.nullable === true) out.nullable = true;
  return out;
}

/**
 * Zod 4 → JSON Schema → Gemini response schema. Gemini accepts an OpenAPI 3.0
 * subset, so strip `$schema`/`additionalProperties` and normalise nullable
 * unions and literal enums into the shape its structured-output decoder takes.
 */
export function toGeminiSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  try {
    const jsonSchema = z.toJSONSchema(schema, { unrepresentable: "any" });
    return sanitizeGeminiSchema(jsonSchema);
  } catch {
    return { type: "string" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Telemetry
// ─────────────────────────────────────────────────────────────────────────────
export interface TelemetryRow {
  route?: string;
  provider?: string;
  model?: string;
  latencyMs?: number;
  tokensIn?: number;
  tokensOut?: number;
  fallbackHop?: number;
  verifierStatus?: string;
  degraded?: boolean;
  detail?: Record<string, unknown>;
}

export function recordTelemetry(row: TelemetryRow): void {
  if (!process.env.DATABASE_URL) return;
  runAfterResponse(() =>
    query(
      `insert into telemetry_runs
         (route, provider, model, latency_ms, tokens_in, tokens_out, fallback_hop, verifier_status, degraded, detail)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
      [
        row.route ?? null,
        row.provider ?? null,
        row.model ?? null,
        row.latencyMs ?? null,
        row.tokensIn ?? null,
        row.tokensOut ?? null,
        row.fallbackHop ?? null,
        row.verifierStatus ?? null,
        row.degraded ?? false,
        row.detail ? JSON.stringify(row.detail) : null,
      ],
    ),
  );
}

// Reuse SDK clients so keep-alive connections are not rebuilt on every hop.
const geminiClients = new Map<string, GoogleGenerativeAI>();
function geminiClient(apiKey: string): GoogleGenerativeAI {
  let client = geminiClients.get(apiKey);
  if (!client) {
    client = new GoogleGenerativeAI(apiKey);
    geminiClients.set(apiKey, client);
  }
  return client;
}

const openAiClients = new Map<string, OpenAI>();
function openAiClient(provider: "groq" | "openrouter", apiKey: string): OpenAI {
  const timeout = timeoutMs();
  const key = `${provider}:${apiKey}:${timeout}`;
  let client = openAiClients.get(key);
  if (!client) {
    client = new OpenAI({
      apiKey,
      baseURL: provider === "groq" ? "https://api.groq.com/openai/v1" : "https://openrouter.ai/api/v1",
      timeout,
      maxRetries: 0,
      defaultHeaders:
        provider === "openrouter"
          ? { "HTTP-Referer": "https://niveshlens.vercel.app", "X-Title": "NiveshLens" }
          : undefined,
    });
    if (openAiClients.size > 8) openAiClients.clear();
    openAiClients.set(key, client);
  }
  return client;
}

// ─────────────────────────────────────────────────────────────────────────────
// Provider adapters
// ─────────────────────────────────────────────────────────────────────────────
interface HopOutput {
  text: string;
  tokensIn: number;
  tokensOut: number;
}

function maxTokens(opts: LLMCallOptions): number {
  const requested = opts.maxOutputTokens;
  if (opts.route && opts.route !== "public_filing") {
    return Math.min(requested ?? INTERACTIVE_MAX_OUTPUT, INTERACTIVE_MAX_OUTPUT);
  }
  return requested ?? DEFAULT_MAX_OUTPUT;
}

async function callGemini(
  systemPrompt: string,
  userPrompt: string,
  schema: z.ZodTypeAny,
  opts: LLMCallOptions,
): Promise<HopOutput> {
  const client = geminiClient(requireEnv("GEMINI_API_KEY"));
  const model = client.getGenerativeModel(
    { model: MODEL_CHAIN[0].model, systemInstruction: systemPrompt },
    { timeout: timeoutMs() },
  );
  const generationConfig = {
    temperature: 0,
    maxOutputTokens: maxTokens(opts),
    responseMimeType: "application/json",
    responseSchema: toGeminiSchema(schema) as never,
  };

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await consumeModelBudget("gemini");
      const result = await model.generateContent({
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig,
      });
      const response = result.response;
      const usage = response.usageMetadata;
      return {
        text: response.text(),
        tokensIn: usage?.promptTokenCount ?? 0,
        tokensOut: usage?.candidatesTokenCount ?? 0,
      };
    } catch (err) {
      lastError = err;
      const message = err instanceof Error ? err.message : String(err);
      const retryable = /\b(429|500|502|503|504)\b|overloaded|high demand/i.test(message);
      if (!retryable || attempt === 2) throw err;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastError;
}

let groqNextAt = 0;
async function groqGate(): Promise<void> {
  const interval = Number(process.env.GROQ_MIN_INTERVAL_MS ?? 0);
  if (!Number.isFinite(interval) || interval <= 0) return;
  const wait = groqNextAt - Date.now();
  if (wait > 0) await sleep(wait);
  groqNextAt = Date.now() + interval;
}

async function callOpenAiCompatible(
  provider: "groq" | "openrouter",
  systemPrompt: string,
  userPrompt: string,
  opts: LLMCallOptions,
): Promise<HopOutput> {
  const hop = MODEL_CHAIN.find((h) => h.provider === provider)!;
  const client = openAiClient(
    provider,
    requireEnv(provider === "groq" ? "GROQ_API_KEY" : "OPENROUTER_API_KEY"),
  );

  // Groq's JSON mode rejects a request whose prompt never says "JSON". The
  // schemas already ask for JSON in most prompts; make it explicit otherwise.
  const jsonPrompt = /\bjson\b/i.test(`${systemPrompt}\n${userPrompt}`)
    ? systemPrompt
    : `${systemPrompt}\nReturn a single JSON object only.`;

  // OpenRouter gets exactly one attempt: the free tier has a 50 requests/day
  // cap, so a retry storm is worse than an honest degradation.
  const attempts = provider === "groq" ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (provider === "groq") await groqGate();
    try {
      await consumeModelBudget(provider);
      const completion = await client.chat.completions.create({
        model: hop.model,
        temperature: 0,
        max_tokens: maxTokens(opts),
        ...(provider === "groq" ? { response_format: { type: "json_object" as const } } : {}),
        messages: [
          // Static system prompt first: Groq's prompt cache keys on the prefix.
          { role: "system", content: jsonPrompt },
          { role: "user", content: userPrompt },
        ],
      });
      return {
        text: completion.choices[0]?.message?.content ?? "",
        tokensIn: completion.usage?.prompt_tokens ?? 0,
        tokensOut: completion.usage?.completion_tokens ?? 0,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Groq returns 400 json_validate_failed when its constrained decoder
      // cannot satisfy the schema. Retry once without response_format and let
      // extractJson + Zod judge the raw completion.
      if (
        provider === "groq" &&
        /\b400\b|json_validate_failed|Failed to validate JSON/i.test(message)
      ) {
        await consumeModelBudget(provider);
        const completion = await client.chat.completions.create({
          model: hop.model,
          temperature: 0,
          max_tokens: maxTokens(opts),
          messages: [
            { role: "system", content: jsonPrompt },
            { role: "user", content: userPrompt },
          ],
        });
        return {
          text: completion.choices[0]?.message?.content ?? "",
          tokensIn: completion.usage?.prompt_tokens ?? 0,
          tokensOut: completion.usage?.completion_tokens ?? 0,
        };
      }
      if (attempt === 0 && /\b429\b/.test(message)) {
        const hint = message.match(/try again in ([\d.]+)\s*s/i)?.[1];
        await sleep(Math.min(Number(hint ?? 8) * 1000 + 500, 70_000));
        continue;
      }
      throw err;
    }
  }
  throw new Error("provider request failed after retry");
}

async function callCloudflare(
  systemPrompt: string,
  userPrompt: string,
  opts: LLMCallOptions,
): Promise<HopOutput> {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) throw new Error("cloudflare_env_missing");
  const hop = MODEL_CHAIN.find((h) => h.provider === "cloudflare")!;

  await consumeModelBudget("cloudflare");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${hop.model}`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0,
        max_tokens: maxTokens(opts),
        response_format: { type: "json_object" },
      }),
      signal: controller.signal,
    },
  ).finally(() => clearTimeout(timer));
  if (!res.ok) throw new Error(`cloudflare_http_${res.status}:${(await res.text()).slice(0, 160)}`);
  const json = (await res.json()) as {
    result?: { response?: string; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    errors?: Array<{ message?: string }>;
  };
  const text = json.result?.response;
  if (typeof text !== "string" || text.length === 0) {
    throw new Error(`cloudflare_empty:${json.errors?.[0]?.message ?? "no response"}`);
  }
  return {
    text,
    tokensIn: json.result?.usage?.prompt_tokens ?? 0,
    tokensOut: json.result?.usage?.completion_tokens ?? 0,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────
export interface LLMCallOptions {
  route?: PrivacyRoute;
  maxOutputTokens?: number;
  historyTurns?: number;
  telemetryRoute?: string;
  /** Return Tier 5 instead of throwing when every provider fails. */
  allowDegraded?: boolean;
}

const SKIP_FOR_ROUTE: Record<PrivacyRoute, Provider[]> = {
  public_filing: [],
  interactive: ["gemini"],
  personal: ["gemini"],
};

function scrubFor(provider: Provider, systemPrompt: string, userPrompt: string) {
  // Gemini must never see user identifiers. Scrub every provider defensively;
  // the returned counts go into telemetry so redaction is observable.
  void provider;
  const sys = scrubPII(systemPrompt);
  const usr = scrubPII(userPrompt);
  return {
    systemPrompt: sys.text,
    userPrompt: usr.text,
    counts: { ...sys.counts, ...usr.counts },
  };
}

async function runHop<T>(
  hop: ModelHop,
  hopIndex: number,
  systemPrompt: string,
  userPrompt: string,
  schema: z.ZodType<T>,
  opts: LLMCallOptions,
  failures: Array<{ provider: string; model: string; reason: string; latencyMs: number }>,
): Promise<LLMResult<T> | null> {
  const started = Date.now();
  const scrubbed = scrubFor(hop.provider, systemPrompt, userPrompt);
  const callOnce = (prompt: string): Promise<HopOutput> =>
    hop.provider === "gemini"
      ? callGemini(scrubbed.systemPrompt, prompt, schema, opts)
      : hop.provider === "cloudflare"
        ? callCloudflare(scrubbed.systemPrompt, prompt, opts)
        : callOpenAiCompatible(hop.provider, scrubbed.systemPrompt, prompt, opts);
  try {
    let raw = await callOnce(scrubbed.userPrompt);
    let latencyMs = Date.now() - started;

    let parsedJson: unknown;
    try {
      parsedJson = extractJson(raw.text);
    } catch (err) {
      const reason = sanitizeErrorText(err instanceof Error ? err.message : "no JSON");
      failures.push({ provider: hop.provider, model: hop.model, reason, latencyMs });
      recordTelemetry({
        route: opts.telemetryRoute,
        provider: hop.provider,
        model: hop.model,
        latencyMs,
        tokensIn: raw.tokensIn,
        tokensOut: raw.tokensOut,
        fallbackHop: hopIndex,
        detail: { outcome: "invalid_json", reason },
      });
      return null;
    }

    let parsed = schema.safeParse(parsedJson);
    let repaired = false;
    // A provider sometimes emits a structurally valid answer with one weak
    // field (most often a quote under the 40-character floor). Dropping the
    // whole answer makes the user pay a fallback hop for a fixable slip, so
    // give the primary hop exactly one corrective retry. The feedback names
    // the failing field and re-states the no-invention rule; nothing is
    // accepted unless it passes the same schema afterwards.
    if (!parsed.success && hopIndex === 1) {
      const first = parsed.error.issues[0];
      const where = first?.path?.length ? `${first.path.join(".")}: ` : "";
      let offending: unknown = parsedJson;
      for (const key of first?.path ?? []) {
        offending = (offending as Record<string | number, unknown> | null)?.[key as string | number];
      }
      const received = JSON.stringify(offending)?.slice(0, 140) ?? "undefined";
      const feedback =
        `${scrubbed.userPrompt}\n\n` +
        `VALIDATION FEEDBACK: your previous JSON failed this check — ${where}${first?.message ?? "invalid"}. ` +
        `The received value was ${received}. ` +
        `Re-emit the complete JSON object with that field fixed. A quote must be a contiguous verbatim substring copied from one ` +
        `excerpt: if it is too short, extend it with the adjacent words from that same excerpt without changing any word, and keep it ` +
        `at least 40 characters (12-39 is allowed only for a short slide/table label that carries the number). ` +
        `Never pad, paraphrase or add an unsupported fact to satisfy the length.`;
      try {
        const second = await callOnce(feedback);
        const secondJson = extractJson(second.text);
        const secondParsed = schema.safeParse(secondJson);
        if (secondParsed.success) {
          raw = second;
          parsed = secondParsed;
          repaired = true;
          latencyMs = Date.now() - started;
        }
      } catch {
        // Keep the original failure; the next hop still gets its turn.
      }
    }

    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const where = first?.path?.length ? `${first.path.join(".")}: ` : "";
      const reason = sanitizeErrorText(`schema: ${where}${first?.message ?? "invalid"}`);
      if (process.env.DEBUG_SCHEMA) {
        let offending: unknown = parsedJson;
        for (const key of first?.path ?? []) {
          offending = (offending as Record<string | number, unknown> | null)?.[key as string | number];
        }
        console.error(
          `[llm:${hop.provider}] ${reason} · got=${JSON.stringify(offending)?.slice(0, 180) ?? "undefined"}`,
        );
      }
      failures.push({ provider: hop.provider, model: hop.model, reason, latencyMs });
      recordTelemetry({
        route: opts.telemetryRoute,
        provider: hop.provider,
        model: hop.model,
        latencyMs,
        tokensIn: raw.tokensIn,
        tokensOut: raw.tokensOut,
        fallbackHop: hopIndex,
        detail: { outcome: "schema_mismatch", reason },
      });
      return null;
    }

    resetBreaker(hop.provider);
    recordTelemetry({
      route: opts.telemetryRoute,
      provider: hop.provider,
      model: hop.model,
      latencyMs,
      tokensIn: raw.tokensIn,
      tokensOut: raw.tokensOut,
      fallbackHop: hopIndex,
      detail: repaired
        ? { outcome: "ok", tier: hop.tier, privacy: hop.privacy, pii: scrubbed.counts, repaired: true }
        : { outcome: "ok", tier: hop.tier, privacy: hop.privacy, pii: scrubbed.counts },
    });
    return {
      data: parsed.data,
      provider: hop.provider,
      model: hop.model,
      tier: hop.tier,
      fallbackHop: hopIndex,
      latencyMs,
      tokensIn: raw.tokensIn,
      tokensOut: raw.tokensOut,
      estCostInr: tokenCostInr(hop.model, raw.tokensIn, raw.tokensOut, "actual"),
      estProdCostInr: tokenCostInr(hop.model, raw.tokensIn, raw.tokensOut, "projected"),
      piiRedactions: scrubbed.counts,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const message = sanitizeErrorText(err instanceof Error ? err.message : String(err));
    const reason = /timeout|abort|timed out/i.test(message)
      ? `timeout (>${timeoutMs()}ms)`
      : message.slice(0, 200);
    failures.push({ provider: hop.provider, model: hop.model, reason, latencyMs });
    if (/\b(429|500|502|503|504)\b|overloaded|high demand|cloudflare_http_5/i.test(message)) {
      trip(hop.provider, reason);
    }
    recordTelemetry({
      route: opts.telemetryRoute,
      provider: hop.provider,
      model: hop.model,
      latencyMs,
      fallbackHop: hopIndex,
      detail: { outcome: "error", reason, breaker: breakerSnapshot()[hop.provider] },
    });
    return null;
  }
}

/**
 * Structured JSON completion through the privacy-aware chain.
 *
 * A named alias for `routeLLM` at call sites that care about the contract
 * (schema-validated JSON, privacy route, honest degradation) rather than the
 * routing internals. `opts.route="personal"` skips Gemini entirely.
 */
export async function generateStructured<T>(
  systemPrompt: string,
  userPrompt: string,
  schema: z.ZodType<T>,
  opts: LLMCallOptions = {},
): Promise<LLMResult<T> | DegradedResult> {
  return routeLLM(systemPrompt, userPrompt, schema, opts);
}

/**
 * Route a structured completion through the privacy-aware chain.
 * `opts.route="personal"` skips Tier 1 (Gemini) entirely.
 */
export async function routeLLM<T>(
  systemPrompt: string,
  userPrompt: string,
  zodSchema: z.ZodType<T>,
  opts: LLMCallOptions = {},
): Promise<LLMResult<T> | DegradedResult> {
  const route = opts.route ?? "public_filing";
  const failures: DegradedResult["failures"] = [];
  const skip = new Set(
    (process.env.MODEL_CHAIN_SKIP ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const routeSkip = new Set(SKIP_FOR_ROUTE[route]);

  let hopIndex = 0;
  for (const hop of MODEL_CHAIN) {
    hopIndex++;
    if (skip.has(hop.provider) || routeSkip.has(hop.provider)) {
      failures.push({
        provider: hop.provider,
        model: hop.model,
        reason: skip.has(hop.provider) ? "skipped_by_MODEL_CHAIN_SKIP" : "skipped_by_privacy_route",
        latencyMs: 0,
      });
      continue;
    }
    if (forcedFailure(hop.provider)) {
      failures.push({
        provider: hop.provider,
        model: hop.model,
        reason: "forced_failure_429",
        latencyMs: 0,
      });
      trip(hop.provider, "forced_failure_429");
      continue;
    }
    if (isBreakerOpen(hop.provider)) {
      failures.push({
        provider: hop.provider,
        model: hop.model,
        reason: "circuit_open",
        latencyMs: 0,
      });
      continue;
    }
    const result = await runHop(hop, hopIndex, systemPrompt, userPrompt, zodSchema, opts, failures);
    if (result) return result;
    if (hop.provider !== "openrouter") await sleep(150);
  }

  if (opts.allowDegraded) return degradedResult(failures);
  throw new AllProvidersFailed(failures);
}

/** Compatibility wrapper: routes and throws on total failure. */
export async function callLLMWithFallback<T>(
  systemPrompt: string,
  userPrompt: string,
  zodSchema: z.ZodType<T>,
  opts: LLMCallOptions = {},
): Promise<LLMResult<T>> {
  const result = await routeLLM(systemPrompt, userPrompt, zodSchema, { ...opts, allowDegraded: false });
  if ("degraded" in result) throw new AllProvidersFailed(result.failures);
  return result;
}

/** Call exactly one provider with the same validation and accounting. */
export async function callProviderOnce<T>(
  provider: Provider,
  systemPrompt: string,
  userPrompt: string,
  zodSchema: z.ZodType<T>,
  opts: LLMCallOptions = {},
): Promise<LLMResult<T>> {
  const hop = MODEL_CHAIN.find((h) => h.provider === provider);
  if (!hop) throw new Error(`Unknown provider: ${provider}`);
  const failures: DegradedResult["failures"] = [];
  const result = await runHop(hop, 1, systemPrompt, userPrompt, zodSchema, opts, failures);
  if (!result) throw new AllProvidersFailed(failures);
  return result;
}
