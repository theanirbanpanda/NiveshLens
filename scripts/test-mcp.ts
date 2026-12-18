import { loadEnv } from "../lib/env";
import { POST } from "../app/api/mcp/route";

/**
 * Stateless MCP smoke test.
 *
 *   npm run test:mcp
 *
 * Calls the route handler directly, so it needs no running dev server. It
 * covers initialize, the initialized notification, tools/list, a real DB-backed
 * tool call, bad-input isError handling, unknown methods/tools, and the optional
 * Bearer guard. No model is called.
 */

loadEnv();

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail: string) {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name.padEnd(52)} ${detail}`);
}

async function rpc(payload: unknown, headers: Record<string, string> = {}) {
  const request = new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
  const response = await POST(request);
  const text = await response.text();
  let json: unknown = null;
  if (text.trim()) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: response.status, text, json };
}

function toolPayload(json: unknown): { isError?: boolean; value?: unknown; raw?: string } {
  const result = (json as { result?: { content?: Array<{ text?: string }>; isError?: boolean } })?.result;
  const raw = result?.content?.[0]?.text;
  if (!raw) return { isError: result?.isError, raw };
  try {
    return { isError: result?.isError, value: JSON.parse(raw), raw };
  } catch {
    return { isError: result?.isError, raw };
  }
}

async function main() {
  console.log("\nNiveshLens MCP smoke test\n");

  const init = await rpc({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "niveshlenstest", version: "1.0.0" },
    },
  });
  const initResult = (init.json as { result?: Record<string, unknown> })?.result;
  check(
    "initialize · protocol and serverInfo",
    init.status === 200 &&
      (init.json as { jsonrpc?: string })?.jsonrpc === "2.0" &&
      (init.json as { id?: number })?.id === 1 &&
      initResult?.protocolVersion === "2025-03-26" &&
      (initResult?.serverInfo as { name?: string })?.name === "niveshlens-mcp" &&
      Boolean((initResult?.capabilities as { tools?: unknown })?.tools),
    `status=${init.status} server=${(initResult?.serverInfo as { name?: string })?.name ?? "—"}`,
  );

  const notification = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
  check(
    "notifications/initialized · 202 empty",
    notification.status === 202 && notification.text === "",
    `status=${notification.status} body=${notification.text.length} chars`,
  );

  const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const tools = ((list.json as { result?: { tools?: Array<{ name: string; inputSchema?: unknown }> } })?.result
    ?.tools ?? []) as Array<{ name: string; inputSchema?: { additionalProperties?: boolean } }>;
  const expected = [
    "get_hidden_exposure",
    "get_ipo_accountability",
    "get_promise_audit",
    "search_verified_filings",
  ];
  check(
    "tools/list · four strict tools",
    tools.length === expected.length &&
      expected.every((name) => tools.some((t) => t.name === name)) &&
      tools.every((t) => t.inputSchema?.additionalProperties === false),
    tools.map((t) => t.name).join(", "),
  );

  const bad = await rpc({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "get_hidden_exposure", arguments: { holdings: "not-an-array" } },
  });
  const badTool = toolPayload(bad.json);
  check(
    "bad input · isError true",
    bad.status === 200 &&
      badTool.isError === true &&
      typeof (badTool.value as { error?: string })?.error === "string",
    `isError=${String(badTool.isError)} message=${(badTool.value as { message?: string })?.message ?? "—"}`,
  );

  const unknownTool = await rpc({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "not_a_tool", arguments: {} },
  });
  const unknownToolPayload = toolPayload(unknownTool.json);
  check(
    "unknown tool · isError true",
    unknownToolPayload.isError === true,
    String((unknownToolPayload.value as { message?: string })?.message ?? "—"),
  );

  const unknownMethod = await rpc({ jsonrpc: "2.0", id: 5, method: "resources/list" });
  check(
    "unknown method · JSON-RPC -32601",
    unknownMethod.status === 200 &&
      (unknownMethod.json as { error?: { code?: number } })?.error?.code === -32601,
    `code=${(unknownMethod.json as { error?: { code?: number } })?.error?.code ?? "—"}`,
  );

  const sample = await rpc({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: {
      name: "search_verified_filings",
      arguments: { symbol: "ATHERENERG", query: "capacity", limit: 2 },
    },
  });
  const samplePayload = toolPayload(sample.json);
  const sampleValue = samplePayload.value as {
    status?: string;
    hits?: Array<{ document?: string; quarter?: string; pageNumber?: number; excerpt?: string }>;
    note?: string;
  };
  const sampleHit = sampleValue?.hits?.[0];
  check(
    "sample tools/call · verbatim filing hits",
    samplePayload.isError !== true &&
      sampleValue?.status === "ok" &&
      (sampleValue.hits?.length ?? 0) > 0 &&
      Boolean(sampleHit?.document && sampleHit?.quarter && sampleHit?.pageNumber && sampleHit?.excerpt) &&
      /SEBI non-advisory/.test(sampleValue.note ?? ""),
    sampleHit
      ? `${sampleHit.document} · ${sampleHit.quarter} · page ${sampleHit.pageNumber}`
      : `status=${sampleValue?.status ?? "—"}`,
  );

  const token = "mcp-smoke-token";
  const previous = process.env.NIVESHLENS_MCP_TOKEN;
  process.env.NIVESHLENS_MCP_TOKEN = token;
  const unauthorized = await rpc({ jsonrpc: "2.0", id: 7, method: "initialize" });
  const authorized = await rpc(
    { jsonrpc: "2.0", id: 8, method: "initialize" },
    { authorization: `Bearer ${token}` },
  );
  if (previous === undefined) delete process.env.NIVESHLENS_MCP_TOKEN;
  else process.env.NIVESHLENS_MCP_TOKEN = previous;
  check(
    "Bearer guard · 401 without / 200 with",
    unauthorized.status === 401 && authorized.status === 200,
    `without=${unauthorized.status} with=${authorized.status}`,
  );

  const previousNodeEnv = process.env.NODE_ENV;
  delete process.env.NIVESHLENS_MCP_TOKEN;
  Object.assign(process.env, { NODE_ENV: "production" });
  const failClosed = await rpc({ jsonrpc: "2.0", id: 9, method: "initialize" });
  Object.assign(process.env, { NODE_ENV: previousNodeEnv });
  if (previous === undefined) delete process.env.NIVESHLENS_MCP_TOKEN;
  else process.env.NIVESHLENS_MCP_TOKEN = previous;
  check(
    "Production fail-closed when token is unset",
    failClosed.status === 401,
    `status=${failClosed.status}`,
  );

  console.log(`\n${passed}/${passed + failed} MCP checks passed${failed === 0 ? "" : " · FAILURES ABOVE"}\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
