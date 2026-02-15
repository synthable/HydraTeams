import http from "node:http";
import type { ProxyConfig } from "./translators/types.js";
import { translateRequest } from "./translators/request.js";
import { translateStream } from "./translators/response.js";
import { translateRequestToResponses } from "./translators/request-responses.js";
import { translateResponsesStream } from "./translators/response-responses.js";
import { translateRequestToGemini } from "./translators/gemini-request.js";
import { translateGeminiStream } from "./translators/gemini-response.js";
import { ProxyLogger } from "./logger.js";
import {
  GEMINI_CODE_ASSIST_HEADERS,
  getGeminiAuthHeaders,
  getGeminiProjectId,
  getGeminiUrl,
} from "./providers/gemini.js";

const DEFAULT_OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const OLLAMA_DEFAULT_URL = "http://localhost:11434/v1/chat/completions";
const CHATGPT_API_URL = "https://chatgpt.com/backend-api/codex/responses";
const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";

const LEAD_MARKER = "hydra:lead";
const TEAMMATE_MARKER = "the user interacts primarily with the team lead";

// ─── Provider URL + headers resolution ───────────────────────────────────────
// Returns the fetch target URL and auth/extra headers for every OpenAI-compatible
// provider. Called once per request so tokens are always fresh.

interface UpstreamTarget {
  url: string;
  headers: Record<string, string>;
}

async function resolveOpenAICompatTarget(
  config: ProxyConfig
): Promise<UpstreamTarget> {
  switch (config.targetProvider) {
    case "openai": {
      const url = config.targetUrl ?? DEFAULT_OPENAI_URL;
      const headers: Record<string, string> = {};
      if (config.openaiApiKey) headers["Authorization"] = `Bearer ${config.openaiApiKey}`;
      return { url, headers };
    }

    case "ollama": {
      return {
        url: config.targetUrl ?? OLLAMA_DEFAULT_URL,
        headers: {}, // Ollama has no auth by default
      };
    }

    default:
      // Should never reach here — config.ts validates provider
      throw new Error(`Unknown provider: ${config.targetProvider as string}`);
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function shouldPassthrough(
  model: string,
  passthroughModels: string[],
  searchText?: string,
): boolean {
  if (passthroughModels.length === 0) return false;
  if (passthroughModels.includes("*")) return model.startsWith("claude-");
  if (passthroughModels.includes("lead")) {
    return !!searchText && searchText.includes(LEAD_MARKER);
  }
  return passthroughModels.includes(model);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

async function handlePassthrough(
  body: string,
  headers: http.IncomingHttpHeaders,
  res: http.ServerResponse,
  url: string
): Promise<void> {
  const forwardHeaders: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const relayKeys = [
    "x-api-key", "authorization", "anthropic-version", "anthropic-beta",
    "cookie", "x-request-id",
  ];
  for (const key of relayKeys) {
    if (headers[key]) forwardHeaders[key] = headers[key] as string;
  }

  const upstream = await fetch(
    `${ANTHROPIC_API_URL}${url.includes("count_tokens") ? "/count_tokens" : ""}`,
    { method: "POST", headers: forwardHeaders, body }
  );

  res.writeHead(upstream.status, {
    "Content-Type": upstream.headers.get("content-type") || "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  if (!upstream.body) { res.end(); return; }

  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } finally {
    reader.releaseLock();
    res.end();
  }
}

// ─── Retry fetch helper ───────────────────────────────────────────────────────
// Shared by all providers: retries on 429 with exponential backoff.

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries = 5,
  onRetry?: (attempt: number, waitMs: number) => void,
  shouldRetry?: (response: Response) => Promise<{ retry: boolean; waitMs?: number }>,
): Promise<Response> {
  let upstream: Response | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    upstream = await fetch(url, init);
    const decision = shouldRetry
      ? await shouldRetry(upstream)
      : { retry: upstream.status === 429 };
    if (!decision.retry) break;
    if (attempt < maxRetries) {
      const waitMs = decision.waitMs ?? Math.min(1000 * Math.pow(2, attempt), 10_000);
      onRetry?.(attempt + 1, waitMs);
      await new Promise(r => setTimeout(r, waitMs));
    }
  }
  return upstream!;
}

function parseRetryAfterMs(headers: Headers): number | undefined {
  const retryAfterMsHeader = headers.get("retry-after-ms");
  if (retryAfterMsHeader) {
    const parsed = Number(retryAfterMsHeader);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  const retryAfter = headers.get("retry-after");
  if (!retryAfter) return undefined;
  const asNumber = Number(retryAfter);
  if (Number.isFinite(asNumber) && asNumber > 0) {
    return Math.round(asNumber * 1000);
  }

  const asDate = Date.parse(retryAfter);
  if (!Number.isNaN(asDate)) {
    const delay = asDate - Date.now();
    return delay > 0 ? delay : undefined;
  }

  return undefined;
}

function parseRetryDelayFromMessage(message: string): number | undefined {
  const retryMatch = message.match(/Please retry in ([0-9.]+(?:ms|s))/i);
  if (!retryMatch?.[1]) return undefined;
  const value = retryMatch[1];
  if (value.endsWith("ms")) {
    const parsed = Number(value.slice(0, -2));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  if (value.endsWith("s")) {
    const parsed = Number(value.slice(0, -1));
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 1000) : undefined;
  }
  return undefined;
}

async function shouldRetryGeminiGeneration(
  response: Response,
): Promise<{ retry: boolean; waitMs?: number }> {
  if (response.status === 503) {
    return { retry: true, waitMs: parseRetryAfterMs(response.headers) };
  }

  if (response.status !== 429) {
    return { retry: false };
  }

  const waitMsFromHeaders = parseRetryAfterMs(response.headers);
  const bodyText = await response.clone().text();
  let terminalQuota = false;
  let waitMsFromBody: number | undefined;

  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string; details?: Array<{ reason?: string }> };
    };
    const details = parsed.error?.details ?? [];
    terminalQuota = details.some((detail) => detail.reason === "QUOTA_EXHAUSTED");
    waitMsFromBody = parseRetryDelayFromMessage(parsed.error?.message ?? "");
  } catch {
    terminalQuota = /QUOTA_EXHAUSTED|per day|daily/i.test(bodyText);
    waitMsFromBody = parseRetryDelayFromMessage(bodyText);
  }

  if (terminalQuota) {
    return { retry: false };
  }

  return { retry: true, waitMs: waitMsFromHeaders ?? waitMsFromBody };
}

function mapGeminiDiscoveryError(error: unknown): {
  status: number;
  type: "authentication_error" | "rate_limit_error" | "api_error" | "invalid_request_error";
  message: string;
  retryAfterMs?: number;
} {
  const status = typeof (error as { status?: unknown })?.status === "number"
    ? (error as { status: number }).status
    : undefined;
  const retryAfterMs = typeof (error as { retryAfterMs?: unknown })?.retryAfterMs === "number"
    ? (error as { retryAfterMs: number }).retryAfterMs
    : undefined;
  const message = error instanceof Error ? error.message : "Project discovery failed";

  if (status === 401 || status === 403) {
    return { status: 401, type: "authentication_error", message };
  }

  if (status === 429) {
    return {
      status: 503,
      type: "api_error",
      message: "Project discovery temporarily unavailable. Please retry shortly.",
      retryAfterMs,
    };
  }

  if (typeof status === "number" && status >= 500) {
    return { status, type: "api_error", message };
  }

  return {
    status: typeof status === "number" && status >= 400 ? status : 400,
    type: "invalid_request_error",
    message,
  };
}

// ─── Server factory ───────────────────────────────────────────────────────────

export function createProxyServer(config: ProxyConfig): http.Server {
  const logger = new ProxyLogger();

  logger.banner({
    targetModel: config.targetModel,
    spoofModel: config.spoofModel,
    port: config.port,
    provider: config.targetProvider,
    passthrough: config.passthroughModels,
  });

  return http.createServer(async (req, res) => {
    const pathname = (req.url || "").split("?")[0];

    // Health check
    if (req.method === "GET" && (pathname === "/" || pathname === "/health")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        status: "ok",
        targetModel: config.targetModel,
        targetProvider: config.targetProvider,
        spoofModel: config.spoofModel,
        passthroughModels: config.passthroughModels,
      }));
      return;
    }

    // Token count estimation (all non-passthrough requests)
    if (req.method === "POST" && pathname === "/v1/messages/count_tokens") {
      const body = await readBody(req);
      try {
        const parsed = JSON.parse(body);
        if (parsed.model && shouldPassthrough(parsed.model, config.passthroughModels, parsed.system)) {
          return handlePassthrough(body, req.headers, res, req.url || "");
        }
        const estimatedTokens = JSON.stringify(parsed.messages || []).length / 4;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ input_tokens: Math.ceil(estimatedTokens) }));
      } catch {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 1000 }));
      }
      return;
    }

    // Only handle POST /v1/messages
    if (req.method !== "POST" || pathname !== "/v1/messages") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { type: "not_found", message: "Not found" } }));
      return;
    }

    try {
      const body = await readBody(req);
      const anthropicReq = JSON.parse(body);

      // ─── Extract text for routing decisions ──────────────────────────────
      let systemText = "";
      if (typeof anthropicReq.system === "string") {
        systemText = anthropicReq.system;
      } else if (Array.isArray(anthropicReq.system)) {
        systemText = anthropicReq.system.map((b: { text?: string }) => b.text || "").join(" ");
      }

      const msgText = (anthropicReq.messages || []).slice(0, 3).map((m: {
        content?: string | Array<{ text?: string }>;
      }) => {
        if (typeof m.content === "string") return m.content;
        if (Array.isArray(m.content)) return m.content.map((b: { text?: string }) => b.text || "").join(" ");
        return "";
      }).join(" ");

      const fullText = systemText + " " + msgText;
      const hasMarker = fullText.includes(LEAD_MARKER);
      const isTeammate = systemText.toLowerCase().includes(TEAMMATE_MARKER);
      const isStreaming = anthropicReq.stream !== false;
      const msgCount = anthropicReq.messages?.length || 0;
      const toolCount = anthropicReq.tools?.length || 0;

      // Teammates always translate; lead passthrough if configured
      const isPassthrough = !isTeammate && shouldPassthrough(
        anthropicReq.model, config.passthroughModels, fullText
      );

      const session = logger.identify({ toolCount, msgCount, isTeammate, systemText });
      logger.logRequest(session, {
        model: anthropicReq.model,
        msgCount,
        toolCount,
        isStreaming,
        isTeammate,
        hasMarker,
        systemLength: systemText.length,
        route: isPassthrough ? "passthrough" : "translate",
        targetModel: isPassthrough ? undefined : config.targetModel,
      });

      // ─── Passthrough to real Anthropic ───────────────────────────────────
      if (isPassthrough) {
        return handlePassthrough(body, req.headers, res, req.url || "");
      }

      // ─── ChatGPT Backend (Responses API — unique wire format) ─────────────
      if (config.targetProvider === "chatgpt") {
        const responsesReq = translateRequestToResponses(anthropicReq, config.targetModel);

        const upstream = await fetchWithRetry(
          CHATGPT_API_URL,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${config.chatgptAccessToken}`,
              "Chatgpt-Account-Id": config.chatgptAccountId || "",
              "User-Agent": "codex-cli/1.0",
            },
            body: JSON.stringify(responsesReq),
          },
          5,
          (attempt, waitMs) => logger.logFile(session, `Rate limited (429), retry ${attempt}/5 in ${waitMs}ms`),
        );

        if (!upstream.ok) {
          const errText = await upstream.text();
          logger.logError(session, `ChatGPT ${upstream.status}: ${errText.slice(0, 300)}`);
          res.writeHead(upstream.status, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: errText } }));
          return;
        }

        if (!upstream.body) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "No response body" } }));
          return;
        }

        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        await translateResponsesStream(upstream.body, res, config.spoofModel);
        return;
      }

      // ─── Gemini Native API (OAuth with Google Cloud) ──────────────────────
      if (config.targetProvider === "gemini" || config.targetProvider === "google") {
        let authHeaders: Record<string, string>;
        try {
          authHeaders = await getGeminiAuthHeaders();
        } catch (authErr) {
          const message = authErr instanceof Error ? authErr.message : "Auth error";
          logger.logError(session, `Auth failed: ${message}`);
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message } }));
          return;
        }

        let projectId: string;
        try {
          projectId = await getGeminiProjectId();
        } catch (projectErr) {
          const mapped = mapGeminiDiscoveryError(projectErr);
          logger.logError(session, `Project discovery failed (${mapped.status}): ${mapped.message}`);

          const responseHeaders: Record<string, string> = { "Content-Type": "application/json" };
          if (mapped.retryAfterMs !== undefined) {
            responseHeaders["Retry-After"] = String(Math.ceil(mapped.retryAfterMs / 1000));
            responseHeaders["retry-after-ms"] = String(mapped.retryAfterMs);
          }

          res.writeHead(mapped.status, responseHeaders);
          res.end(JSON.stringify({ type: "error", error: { type: mapped.type, message: mapped.message } }));
          return;
        }

        const geminiReq = translateRequestToGemini(anthropicReq, config.targetModel, projectId);
        const geminiUrl = config.targetUrl ?? getGeminiUrl(config.targetModel, isStreaming);

        const upstream = await fetchWithRetry(
          geminiUrl,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...GEMINI_CODE_ASSIST_HEADERS,
              ...authHeaders,
            },
            body: JSON.stringify(geminiReq),
          },
          5,
          (attempt, waitMs) => logger.logFile(session, `Rate limited (429), retry ${attempt}/5 in ${waitMs}ms`),
          shouldRetryGeminiGeneration,
        );

        if (!upstream.ok) {
          const errText = await upstream.text();
          logger.logError(session, `gemini ${upstream.status}: ${errText}`);
          const errorType =
            upstream.status === 429 ? "rate_limit_error" :
            upstream.status === 401 ? "authentication_error" :
            upstream.status >= 500  ? "api_error" :
            "invalid_request_error";
          res.writeHead(upstream.status, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ type: "error", error: { type: errorType, message: errText } }));
          return;
        }

        if (!upstream.body) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "No response body" } }));
          return;
        }

        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        await translateGeminiStream(upstream.body, res, config.spoofModel);
        return;
      }

      // ─── OpenAI-compatible providers: openai | ollama ──────────────────
      let target: UpstreamTarget;
      try {
        target = await resolveOpenAICompatTarget(config);
      } catch (authErr) {
        const message = authErr instanceof Error ? authErr.message : "Auth error";
        logger.logError(session, `Auth failed: ${message}`);
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message } }));
        return;
      }

      const openaiReq = translateRequest(anthropicReq, config.targetModel);

      if (!isStreaming) {
        openaiReq.stream = false;
        delete openaiReq.stream_options;
      }

      const upstream = await fetchWithRetry(
        target.url,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...target.headers,
          },
          body: JSON.stringify(openaiReq),
        },
        5,
        (attempt, waitMs) => logger.logFile(session, `Rate limited (429), retry ${attempt}/5 in ${waitMs}ms`),
      );

      if (!upstream.ok) {
        const errText = await upstream.text();
        const status = upstream.status;
        logger.logError(session, `${config.targetProvider} ${status}: ${errText.slice(0, 300)}`);
        const errorType =
          status === 429 ? "rate_limit_error" :
          status === 401 ? "authentication_error" :
          status >= 500  ? "api_error" :
          "invalid_request_error";
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: errorType, message: errText } }));
        return;
      }

      // Non-streaming response
      if (!isStreaming) {
        const openaiRes = await upstream.json() as {
          choices?: Array<{
            message?: {
              content?: string;
              tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
            };
            finish_reason?: string;
          }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        const choice = openaiRes.choices?.[0];
        const content: Array<{
          type: string; text?: string; id?: string; name?: string; input?: unknown;
        }> = [];
        if (choice?.message?.content) {
          content.push({ type: "text", text: choice.message.content });
        }
        if (choice?.message?.tool_calls) {
          for (const tc of choice.message.tool_calls) {
            content.push({
              type: "tool_use", id: tc.id, name: tc.function.name,
              input: JSON.parse(tc.function.arguments || "{}"),
            });
          }
        }
        const stopReason =
          choice?.finish_reason === "tool_calls" ? "tool_use" :
          choice?.finish_reason === "length"     ? "max_tokens" :
          "end_turn";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          id: `msg_${Date.now()}`,
          type: "message",
          role: "assistant",
          model: config.spoofModel,
          content,
          stop_reason: stopReason,
          usage: {
            input_tokens: openaiRes.usage?.prompt_tokens || 0,
            output_tokens: openaiRes.usage?.completion_tokens || 0,
          },
        }));
        return;
      }

      // Streaming response
      if (!upstream.body) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "No response body" } }));
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      await translateStream(upstream.body, res, config.spoofModel);

    } catch (err) {
      const message = err instanceof Error ? err.message : "Internal proxy error";
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
      }
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message } }));
    }
  });
}
