"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * "Connect AI" panel.
 *
 * MCP is configured inside the AI client, not linked from our page, so this
 * panel makes the server discoverable: it shows the exact endpoint, gives
 * copy-paste configs for the clients that support remote MCP, and runs a real
 * initialize + tools/list handshake against our own route. No model runs.
 */

interface TestResult {
  ok: boolean;
  text: string;
}

function snippetFor(endpoint: string) {
  return {
    claudeCode: `claude mcp add --transport http niveshlens ${endpoint}`,
    cursor: JSON.stringify(
      { mcpServers: { niveshlens: { url: endpoint } } },
      null,
      2,
    ),
    vscode: JSON.stringify(
      { servers: { niveshlens: { type: "http", url: endpoint } } },
      null,
      2,
    ),
    stdio: JSON.stringify(
      {
        mcpServers: {
          niveshlens: {
            command: "npx",
            args: ["-y", "mcp-remote", endpoint],
          },
        },
      },
      null,
      2,
    ),
  };
}

function CopyButton({
  id,
  copied,
  onCopy,
}: {
  id: string;
  copied: string | null;
  onCopy: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onCopy(id)}
      className="shrink-0 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-1 text-[10px] font-medium text-sub transition hover:border-[var(--border-focus)] hover:bg-[var(--bg-active)]"
    >
      {copied === id ? "Copied" : "Copy"}
    </button>
  );
}

function Snippet({
  id,
  label,
  note,
  code,
  copied,
  onCopy,
}: {
  id: string;
  label: string;
  note?: string;
  code: string;
  copied: string | null;
  onCopy: (id: string) => void;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3 py-2">
        <p className="min-w-0 truncate text-[11px] font-medium text-sub">{label}</p>
        <CopyButton id={id} copied={copied} onCopy={onCopy} />
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 text-[11px] leading-relaxed text-sub">
        <code>{code}</code>
      </pre>
      {note && (
        <p className="border-t border-[var(--border-hairline)] px-3 py-2 text-[10px] leading-relaxed text-dim">
          {note}
        </p>
      )}
    </div>
  );
}

export function ConnectAiPanel({
  label = "MCP Server",
  locked = false,
  onLockedClick,
}: {
  label?: string;
  locked?: boolean;
  onLockedClick?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [endpoint, setEndpoint] = useState("/api/mcp");
  const [copied, setCopied] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [mounted, setMounted] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Portals need a real document.body. Deferring to an effect keeps the panel
  // from ever trying to portal during SSR, hydration or a Fast Refresh pass
  // where the body is not attached yet.
  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setEndpoint(`${window.location.origin}/api/mcp`);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [open]);

  const copy = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setCopied(id);
    window.setTimeout(() => setCopied((current) => (current === id ? null : current)), 1600);
  }, []);

  const runTest = useCallback(async () => {
    setTesting(true);
    setTest(null);
    try {
      const init = await fetch("/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "niveshlens-ui", version: "1.0.0" },
          },
        }),
      });
      if (init.status === 401) {
        setTest({
          ok: false,
          text: "HTTP 401 · this server requires an Authorization: Bearer token. Add the header in your AI client.",
        });
        return;
      }
      if (!init.ok) {
        setTest({ ok: false, text: `HTTP ${init.status} · the endpoint did not answer the MCP handshake.` });
        return;
      }
      const initJson = (await init.json()) as {
        result?: { protocolVersion?: string; serverInfo?: { name?: string } };
      };
      const list = await fetch("/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      const listJson = (await list.json()) as { result?: { tools?: unknown[] } };
      const toolCount = listJson.result?.tools?.length ?? 0;
      if (!initJson.result || toolCount === 0) {
        setTest({ ok: false, text: "The endpoint answered but returned no MCP tools." });
        return;
      }
      setTest({
        ok: true,
        text: `Connected · protocol ${initJson.result.protocolVersion ?? "unknown"} · ${initJson.result.serverInfo?.name ?? "server"} · ${toolCount} tools`,
      });
    } catch {
      setTest({ ok: false, text: "Could not reach the endpoint from this browser." });
    } finally {
      setTesting(false);
    }
  }, []);

  const endpoints = snippetFor(endpoint);
  const remoteOrigin = endpoint.replace(/\/api\/mcp$/, "");
  const isLocalOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(endpoint);
  const publicEndpoint = isLocalOrigin
    ? "https://<your-deployed-domain>/api/mcp"
    : `${remoteOrigin}/api/mcp`;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (locked) {
            onLockedClick?.();
            return;
          }
          setOpen(true);
        }}
        aria-haspopup="dialog"
        aria-label={
          locked
            ? "Open MCP server connection details — load a portfolio first"
            : "Open MCP server connection details"
        }
        title={locked ? "Load a portfolio first" : undefined}
        className="header-action whitespace-nowrap"
      >
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          className="h-3.5 w-3.5"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 7V3m6 4V3M7 7h10v4a5 5 0 0 1-10 0V7Zm5 9v5" />
        </svg>
        {label}
      </button>

      {mounted &&
        open &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--overlay)] p-0 backdrop-blur-sm sm:items-center sm:p-4"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setOpen(false);
            }}
          >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="connect-ai-title"
            className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-[var(--border-hairline)] surface-card shadow-2xl sm:rounded-2xl"
          >
            <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3">
              <div className="min-w-0">
                <h2 id="connect-ai-title" className="text-sm font-semibold text-main">
                  Connect an AI app
                </h2>
                <p className="mt-0.5 text-[11px] leading-relaxed text-dim">
                  Read-only MCP server · 4 tools · no portfolio upload, no credentials
                </p>
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setOpen(false)}
                className="shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs text-sub transition hover:bg-[var(--bg-active)]"
                aria-label="Close"
              >
                Close
              </button>
            </div>

            <div className="space-y-3 px-4 py-4">
              <div className="rounded-xl border border-[var(--border-hairline)] surface-subtle p-3">
                <p className="text-[10px] uppercase tracking-wide text-dim">Server URL</p>
                <div className="mt-1.5 flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-md bg-[var(--bg-subtle)] px-2 py-1.5 text-[11px] text-main">
                    {endpoint}
                  </code>
                  <CopyButton id="endpoint" copied={copied} onCopy={() => void copy("endpoint", endpoint)} />
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void runTest()}
                    disabled={testing}
                    className="btn-primary min-h-8 rounded-lg px-3 py-1 text-[11px] font-semibold disabled:opacity-60"
                  >
                    {testing ? "Testing…" : "Test handshake"}
                  </button>
                  {test && (
                    <p
                      role="status"
                      className={`text-[11px] leading-relaxed ${test.ok ? "text-main" : "text-[var(--amber-text)]"}`}
                    >
                      {test.text}
                    </p>
                  )}
                </div>
              </div>

              <div
                className={`rounded-xl border px-3 py-2.5 text-[11px] leading-relaxed ${
                  isLocalOrigin
                    ? "border-amber-400/20 bg-amber-400/[0.06] text-[var(--amber-text)]"
                    : "border-[var(--border-hairline)] surface-subtle text-sub"
                }`}
              >
                <span className={`font-medium ${isLocalOrigin ? "text-[var(--amber-text)]" : "text-main"}`}>
                  Where this URL works.
                </span>{" "}
                {isLocalOrigin ? (
                  <>
                    Clients running on this machine (Claude Code, Cursor, VS Code, Windsurf) can reach{" "}
                    <code className="rounded bg-[var(--bg-subtle)] px-1">{endpoint}</code>. Claude.ai and Claude
                    Desktop custom connectors run in Anthropic&apos;s cloud, so they need a public HTTPS URL — deploy
                    the app first, then paste{" "}
                    <code className="rounded bg-[var(--bg-subtle)] px-1">{publicEndpoint}</code> there.
                  </>
                ) : (
                  <>
                    This is a public HTTPS endpoint. Paste{" "}
                    <code className="rounded bg-[var(--bg-subtle)] px-1">{endpoint}</code> into Claude Code, Cursor,
                    VS Code, Windsurf, or Claude.ai / Desktop custom connectors. No tunnel or extra deploy step is
                    needed.
                  </>
                )}
              </div>

              <Snippet
                id="claude-code"
                label="Claude Code · terminal"
                code={endpoints.claudeCode}
                copied={copied}
                onCopy={(id) => void copy(id, endpoints.claudeCode)}
                note="Adds the server for this project. Run /mcp inside Claude Code to see the four tools."
              />
              <Snippet
                id="cursor"
                label="Cursor · .cursor/mcp.json"
                code={endpoints.cursor}
                copied={copied}
                onCopy={(id) => void copy(id, endpoints.cursor)}
              />
              <Snippet
                id="vscode"
                label="VS Code · .vscode/mcp.json"
                code={endpoints.vscode}
                copied={copied}
                onCopy={(id) => void copy(id, endpoints.vscode)}
              />
              <Snippet
                id="stdio"
                label="Stdio-only clients · claude_desktop_config.json"
                code={endpoints.stdio}
                copied={copied}
                onCopy={(id) => void copy(id, endpoints.stdio)}
                note="Uses mcp-remote to bridge a local HTTP endpoint. Restart the client after saving."
              />

              <div className="rounded-xl border border-[var(--border-hairline)] surface-subtle px-3 py-3 text-[10px] leading-relaxed text-dim">
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-sub">
                  Four read-only tools
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {[
                    "get_hidden_exposure",
                    "get_ipo_accountability",
                    "get_promise_audit",
                    "search_verified_filings",
                  ].map((tool) => (
                    <code
                      key={tool}
                      className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-sub"
                    >
                      {tool}
                    </code>
                  ))}
                </div>
                <p className="mt-2.5">
                  Every answer is a Postgres read with page-level citations; no LLM is called. The server exposes no
                  portfolio upload or credentials.
                </p>
                <p className="mt-2">
                  If the server sets <code className="text-sub">NIVESHLENS_MCP_TOKEN</code>, every client must send{" "}
                  <code className="text-sub">Authorization: Bearer &lt;token&gt;</code>. For JSON configs, add it
                  under a <code className="text-sub">headers</code> object beside{" "}
                  <code className="text-sub">url</code>. The test above returns 401 when a token is required.
                </p>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
