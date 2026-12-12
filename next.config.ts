import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // These routes read JSON artefacts at runtime; make sure they ship with the
  // server bundle.
  outputFileTracingIncludes: {
    "/api/evals": ["./evals/results.json"],
    "/api/observatory": ["./data/evals-latest.json"],
  },
};

export default nextConfig;
