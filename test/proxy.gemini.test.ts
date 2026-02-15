import type http from "node:http";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProxyConfig } from "../src/translators/types.js";
import { buildAnthropicRequest } from "./fixtures/anthropic.js";
import { createMockServerResponse } from "./mocks/http.js";

function createGeminiConfig(): ProxyConfig {
  return {
    port: 0,
    targetModel: "gemini-2.5-flash",
    targetProvider: "gemini",
    targetUrl: undefined,
    openaiApiKey: "",
    spoofModel: "claude-sonnet-4-5-20250929",
    passthroughModels: [],
  };
}

function createMockIncomingMessage(body: unknown): http.IncomingMessage {
  const payload = JSON.stringify(body);
  const req = new Readable({
    read() {
      this.push(payload);
      this.push(null);
    },
  }) as unknown as http.IncomingMessage;

  req.method = "POST";
  req.url = "/v1/messages";
  req.headers = { "content-type": "application/json" };

  return req;
}

async function sendProxyRequest(server: http.Server, body: unknown): Promise<{
  statusCode: number | undefined;
  body: unknown;
}> {
  const handler = server.listeners("request")[0] as (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ) => Promise<void>;

  const req = createMockIncomingMessage(body);
  const { response, state, output } = createMockServerResponse();

  await handler(req, response);

  const text = output();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = text;
  }

  return {
    statusCode: state.statusCode,
    body: parsed,
  };
}

describe("proxy gemini error mapping", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("maps discovery 429 to 503 api_error", async () => {
    vi.doMock("../src/providers/gemini.js", () => ({
      getGeminiAuthHeaders: vi.fn(async () => ({ Authorization: "Bearer token" })),
      getGeminiUrl: vi.fn(() => "https://mock-gemini.local/v1internal:generateContent"),
      getGeminiProjectId: vi.fn(async () => {
        const err = new Error("rate limited during discovery") as Error & {
          status?: number;
          phase?: string;
          retryAfterMs?: number;
        };
        err.status = 429;
        err.phase = "discovery";
        err.retryAfterMs = 3000;
        throw err;
      }),
      GEMINI_CODE_ASSIST_HEADERS: {},
    }));

    const { createProxyServer } = await import("../src/proxy.js");
    const server = createProxyServer(createGeminiConfig());

    const response = await sendProxyRequest(
      server,
      buildAnthropicRequest({
        stream: false,
        messages: [{ role: "user", content: "hello" }],
      })
    );

    expect(response.statusCode).toBe(503);
    expect(response.body).toMatchObject({
      type: "error",
      error: {
        type: "api_error",
      },
    });
  });

  it("maps discovery auth failures to 401 authentication_error", async () => {
    vi.doMock("../src/providers/gemini.js", () => ({
      getGeminiAuthHeaders: vi.fn(async () => ({ Authorization: "Bearer token" })),
      getGeminiUrl: vi.fn(() => "https://mock-gemini.local/v1internal:generateContent"),
      getGeminiProjectId: vi.fn(async () => {
        const err = new Error("no auth") as Error & { status?: number; phase?: string };
        err.status = 401;
        err.phase = "discovery";
        throw err;
      }),
      GEMINI_CODE_ASSIST_HEADERS: {},
    }));

    const { createProxyServer } = await import("../src/proxy.js");
    const server = createProxyServer(createGeminiConfig());

    const response = await sendProxyRequest(
      server,
      buildAnthropicRequest({
        stream: false,
        messages: [{ role: "user", content: "hello" }],
      })
    );

    expect(response.statusCode).toBe(401);
    expect(response.body).toMatchObject({
      type: "error",
      error: {
        type: "authentication_error",
      },
    });
  });

  it("keeps generation-phase retryable 429 as rate_limit_error", async () => {
    vi.doMock("../src/providers/gemini.js", () => ({
      getGeminiAuthHeaders: vi.fn(async () => ({ Authorization: "Bearer token" })),
      getGeminiUrl: vi.fn(() => "https://mock-gemini.local/v1internal:generateContent"),
      getGeminiProjectId: vi.fn(async () => "resolved-project-id"),
      GEMINI_CODE_ASSIST_HEADERS: {},
    }));

    const fetchMock = vi.fn(async () =>
      new Response("upstream rate limited", {
        status: 429,
        headers: { "content-type": "text/plain" },
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    vi.spyOn(global, "setTimeout").mockImplementation((fn: TimerHandler) => {
      if (typeof fn === "function") {
        fn();
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    });

    const { createProxyServer } = await import("../src/proxy.js");
    const server = createProxyServer(createGeminiConfig());

    const response = await sendProxyRequest(
      server,
      buildAnthropicRequest({
        stream: false,
        messages: [{ role: "user", content: "hello" }],
      })
    );

    expect(response.statusCode).toBe(429);
    expect(response.body).toMatchObject({
      type: "error",
      error: {
        type: "rate_limit_error",
      },
    });
    expect(fetchMock).toHaveBeenCalled();
  });
});
