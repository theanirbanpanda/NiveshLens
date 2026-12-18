import { timingSafeEqual } from "node:crypto";
import { MCP_TOOLS, callMcpTool, McpToolError } from "@/lib/mcpServer";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROTOCOL_VERSION = "2025-03-26";
const SERVER_INFO = { name: "niveshlens-mcp", version: "1.0.0" };

type RpcId = number | string | null;

interface RpcError {
  code: number;
  message: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function rpcError(id: RpcId, code: number, message: string): Response {
  return json({ jsonrpc: "2.0", id, error: { code, message } });
}

function isAuthorized(request: Request): boolean {
  const expected = process.env.NIVESHLENS_MCP_TOKEN;
  if (!expected) {
    // Local dev stays open for convenience; a deployed production endpoint
    // must never default to unauthenticated access when the secret is absent.
    if (process.env.NODE_ENV === "production" || process.env.MCP_REQUIRE_TOKEN === "1") return false;
    return true;
  }
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const provided = header.slice("Bearer ".length);
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function toolError(id: RpcId, message: string): Response {
  return json({
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text: JSON.stringify({ error: "TOOL_ERROR", message }) }],
      isError: true,
    },
  });
}

/**
 * Stateless Streamable HTTP MCP endpoint.
 *
 * POST-only JSON-RPC 2.0 over the Node runtime. NIVESHLENS_MCP_TOKEN is the
 * Bearer guard. In production it fails closed when the secret is unset; only
 * local development allows requests without it. No MCP session state, broker
 * credentials or tokens are stored. Tool calls are DB reads only — no model,
 * no crawl, no PDF download.
 */
export async function POST(request: Request): Promise<Response> {
  const limited = await enforceRateLimit(request, {
    scope: "mcp",
    perMinute: 120,
    perDayIp: 1000,
    globalGroup: "compute",
    globalPerDay: 3000,
  });
  if (limited) return limited;
  if (!isAuthorized(request)) {
    const error: RpcError = { code: -32001, message: "Unauthorized: invalid or missing Bearer token." };
    return json({ jsonrpc: "2.0", id: null, error }, 401);
  }

  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch (err) {
    if (isBodyTooLarge(err)) {
      return json(
        { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body is too large." } },
        413,
      );
    }
    return rpcError(null, -32700, "Parse error: request body must be valid JSON.");
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return rpcError(null, -32600, "Invalid Request: expected one JSON-RPC object.");
  }

  const message = body as Record<string, unknown>;
  const id: RpcId =
    typeof message.id === "string" || typeof message.id === "number" ? message.id : null;
  const method = typeof message.method === "string" ? message.method : "";
  const params = message.params;

  if (message.jsonrpc !== "2.0" || !method) {
    return rpcError(id, -32600, "Invalid Request: jsonrpc must be '2.0' and method must be set.");
  }

  // MCP notifications get no JSON-RPC result. 202 is the Streamable HTTP
  // acknowledgement the protocol expects.
  if (method === "notifications/initialized" || (method.startsWith("notifications/") && id === null)) {
    return new Response(null, { status: 202 });
  }

  if (method === "initialize") {
    return json({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        serverInfo: SERVER_INFO,
        capabilities: { tools: {} },
      },
    });
  }

  if (method === "tools/list") {
    return json({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
  }

  if (method === "ping") {
    return json({ jsonrpc: "2.0", id, result: {} });
  }

  if (method === "tools/call") {
    const call = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
    const name = typeof call.name === "string" ? call.name : "";
    if (!name) {
      return toolError(id, "Invalid tool call: 'name' must be a non-empty string.");
    }

    try {
      const result = await callMcpTool(name, call.arguments ?? {});
      return json({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result) }],
        },
      });
    } catch (err) {
      const message =
        err instanceof McpToolError
          ? err.message
          : err instanceof Error
            ? err.message
            : "The tool call failed.";
      return toolError(id, message);
    }
  }

  return rpcError(id, -32601, `Method not found: ${method}`);
}
