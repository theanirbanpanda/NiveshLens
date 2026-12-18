import { after } from "next/server";

/**
 * Schedule best-effort persistence (telemetry, cache writes, LRU touches) after
 * the response has been sent. In a Next request scope this keeps the work alive
 * on serverless runtimes; in scripts/tests outside a request it degrades to the
 * original fire-and-forget behaviour and never throws.
 */
export function runAfterResponse(task: () => Promise<unknown>): void {
  const run = async () => {
    try {
      await task();
    } catch {
      // Best-effort work must never surface as an unhandled rejection.
    }
  };
  try {
    after(run);
  } catch {
    void run();
  }
}
