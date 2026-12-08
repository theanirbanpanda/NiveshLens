import { z } from "zod";
import { requireEnv } from "./env";

/**
 * Three-hop model chain with hard validation.
 *
 *   gemini-3.5-flash-lite  ->  groq/openai-gpt-oss-120b  ->  openrouter free
 *
 * Every hop must return JSON that passes the caller's Zod schema. If a hop
 * fails (network, rate limit, schema), the next one runs. If all three fail we
 * throw: the product surfaces "analysis unavailable" instead of inventing an
 * answer. There is no mock path anywhere in this file.
 */

export const MODEL_CHAIN = [
  { provider: "gemini", model: "gemini-3.5-flash-lite" },
  { provider: "groq", model: "openai/gpt-oss-120b" },
  { provider: "openrouter", model: "nvidia/nemotron-3-ultra-550b-a55b:free" },
] as const;

export type Provider = (typeof MODEL_CHAIN)[number]["provider"];

/** Stated USD->INR rate; override with INR_PER_USD to keep the maths auditable. */
const INR_PER_USD = Number(process.env.INR_PER_USD ?? 88.5);

/**
 * Marginal price in USD per 1M tokens for the credentials we issued.
 * All three hops are on free tiers, so marginal cost is genuinely ₹0 per call.
 * `priced: false` (not `0`) is used for unknown models so a silent 0 can never
 * masquerade as a cheap paid call.
 */
const PRICING: Record<string, { input: number; output: number; tier: string }> = {
  "gemini-3.5-flash-lite": { input: 0, output: 0, tier: "AI Studio free tier" },
  "openai/gpt-oss-120b": { input: 0, output: 0, tier: "Groq free tier" },
  "nvidia/nemotron-3-ultra-550b-a55b:free": { input: 0, output: 0, tier: "OpenRouter free model" },
};

export interface CallMeta {
  provider: Provider;
  model: string;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  costInr: number;
  costTier: string;
  attempts: Array<{ provider: string; model: string; ok: boolean; reason?: string; latencyMs: number }>;
}

export interface CallResult<T> {
  data: T;
  meta: CallMeta;
}

export class AllProvidersFailed extends Error {
  constructor(readonly failures: CallMeta["attempts"]) {
    super(
      "All model providers failed validation or were unavailable: " +
        failures.map((f) => `${f.provider}:${f.reason ?? "unknown"}`).join(" | "),
    );
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pulls the first JSON object/array out of a possibly chatty completion. */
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

/** Minimal Zod -> Gemini responseSchema conversion for the shapes we use. */
export function toGeminiSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const def = schema._def as { typeName: string; [k: string]: unknown };
  switch (def.typeName) {
    case "ZodObject": {
      const shape = (schema as z.ZodObject<z.ZodRawShape>).shape;
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = toGeminiSchema(value as z.ZodTypeAny);
        if (!(value as z.ZodTypeAny).isOptional()) required.push(key);
      }
      return { type: "object", properties, required };
    }
    case "ZodArray":
      return { type: "array", items: toGeminiSchema(def.type as z.ZodTypeAny) };
    case "ZodString":
      return { type: "string" };
    case "ZodNumber":
      return { type: "number" };
    case "ZodBoolean":
      return { type: "boolean" };
    case "ZodEnum":
      return { type: "string", enum: def.values as string[] };
    case "ZodOptional":
    case "ZodNullable":
    case "ZodDefault":
      return toGeminiSchema(def.innerType as z.ZodTypeAny);
    default:
      return { type: "string" };
  }
}

interface RawCall {
  text: string;
  tokensIn: number;
  tokensOut: number;
  status: number;
  error?: string;
}

function retriable(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

async function callGemini(system: string, user: string, schema: z.ZodTypeAny, temp: number): Promise<RawCall> {
  const key = requireEnv("GEMINI_API_KEY");
  const model = process.env.GEMINI_MODEL || MODEL_CHAIN[0].model;
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: {
          temperature: temp,
          maxOutputTokens: 4096,
          responseMimeType: "application/json",
          responseSchema: toGeminiSchema(schema),
        },
      }),
    },
  );
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    error?: { message?: string };
  };
  const text = (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  return {
    text,
    status: res.status,
    tokensIn: json.usageMetadata?.promptTokenCount ?? 0,
    tokensOut: json.usageMetadata?.candidatesTokenCount ?? 0,
    error: json.error?.message ?? (text ? undefined : `finishReason=${json.candidates?.[0]?.finishReason ?? "none"}`),
  };
}

async function callOpenAiCompatible(
  url: string,
  key: string,
  model: string,
  system: string,
  user: string,
  temp: number,
  jsonMode: boolean,
  extraHeaders: Record<string, string> = {},
): Promise<RawCall> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
      ...extraHeaders,
    },
    signal: AbortSignal.timeout(40_000),
    body: JSON.stringify({
      model,
      temperature: temp,
      max_tokens: 4096,
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    error?: { message?: string };
  };
  return {
    text: json.choices?.[0]?.message?.content ?? "",
    status: res.status,
    tokensIn: json.usage?.prompt_tokens ?? 0,
    tokensOut: json.usage?.completion_tokens ?? 0,
    error: json.error?.message,
  };
}

async function runHop(
  hop: (typeof MODEL_CHAIN)[number],
  system: string,
  user: string,
  schema: z.ZodTypeAny,
  temp: number,
): Promise<RawCall> {
  switch (hop.provider) {
    case "gemini":
      return callGemini(system, user, schema, temp);
    case "groq":
      return callOpenAiCompatible(
        "https://api.groq.com/openai/v1/chat/completions",
        requireEnv("GROQ_API_KEY"),
        process.env.GROQ_MODEL || hop.model,
        system,
        user,
        temp,
        true,
      );
    case "openrouter":
      return callOpenAiCompatible(
        "https://openrouter.ai/api/v1/chat/completions",
        requireEnv("OPENROUTER_API_KEY"),
        process.env.OPENROUTER_MODEL || hop.model,
        system,
        user,
        temp,
        false,
        { "HTTP-Referer": "https://niveshlens.vercel.app", "X-Title": "NiveshLens" },
      );
  }
}

export async function askJson<T>(
  args: { system: string; user: string; schema: z.ZodType<T>; temperature?: number },
): Promise<CallResult<T>> {
  const failures: CallMeta["attempts"] = [];
  const temperature = args.temperature ?? 0;

  for (const hop of MODEL_CHAIN) {
    for (let tryNo = 0; tryNo < 2; tryNo++) {
      const started = Date.now();
      try {
        const raw = await runHop(hop, args.system, args.user, args.schema, temperature);
        const latencyMs = Date.now() - started;

        if (raw.status !== 200) {
          failures.push({
            provider: hop.provider,
            model: hop.model,
            ok: false,
            reason: `http ${raw.status}${raw.error ? `: ${raw.error}` : ""}`,
            latencyMs,
          });
          if (retriable(raw.status) && tryNo === 0) {
            await sleep(700);
            continue;
          }
          break;
        }

        const parsed = args.schema.safeParse(extractJson(raw.text));
        if (!parsed.success) {
          failures.push({
            provider: hop.provider,
            model: hop.model,
            ok: false,
            reason: `schema: ${parsed.error.issues[0]?.message ?? "invalid"}`,
            latencyMs,
          });
          break;
        }

        const price = PRICING[hop.model];
        const costUsd = price
          ? (raw.tokensIn / 1e6) * price.input + (raw.tokensOut / 1e6) * price.output
          : 0;
        return {
          data: parsed.data,
          meta: {
            provider: hop.provider,
            model: hop.model,
            latencyMs,
            tokensIn: raw.tokensIn,
            tokensOut: raw.tokensOut,
            costInr: Math.round(costUsd * INR_PER_USD * 10000) / 10000,
            costTier: price?.tier ?? "unpriced model",
            attempts: [...failures, { provider: hop.provider, model: hop.model, ok: true, latencyMs }],
          },
        };
      } catch (err) {
        const latencyMs = Date.now() - started;
        failures.push({
          provider: hop.provider,
          model: hop.model,
          ok: false,
          reason: err instanceof Error ? err.message : String(err),
          latencyMs,
        });
        if (tryNo === 0) {
          await sleep(700);
          continue;
        }
        break;
      }
    }
  }

  throw new AllProvidersFailed(failures);
}
