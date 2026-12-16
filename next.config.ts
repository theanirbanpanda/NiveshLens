import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The floating dev indicator is a developer affordance, not product chrome.
  devIndicators: false,
  // These routes read JSON artefacts at runtime; make sure they ship with the
  // server bundle.
  outputFileTracingIncludes: {
    "/api/evals": ["./evals/results.json"],
    "/api/observatory": ["./data/evals-latest.json"],
  },
};

export default nextConfig;
