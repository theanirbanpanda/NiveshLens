import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // /api/evals reads the harness artefact at runtime; make sure Vercel ships it.
  outputFileTracingIncludes: {
    "/api/evals": ["./evals/results.json"],
  },
};

export default nextConfig;
