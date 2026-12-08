import fs from "node:fs";
import path from "node:path";

/**
 * Next.js loads .env.local by itself. Terminal scripts (ingest/eval) do not,
 * so we hydrate process.env here. Real environment variables always win.
 */
let hydrated = false;

export function loadEnv(): void {
  if (hydrated) return;
  hydrated = true;
  if (process.env.DATABASE_URL && process.env.GEMINI_API_KEY) return;

  const file = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(file)) return;

  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) process.env[key] = value;
  }
}

export function requireEnv(key: string): string {
  loadEnv();
  const v = process.env[key];
  if (!v) throw new Error(`Missing required environment variable: ${key}`);
  return v;
}
