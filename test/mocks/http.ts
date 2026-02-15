import type * as http from "node:http";
import { vi } from "vitest";

export interface MockResponseState {
  chunks: string[];
  ended: boolean;
  statusCode?: number;
  headers: Record<string, string>;
}

export function createMockServerResponse(): {
  response: http.ServerResponse;
  state: MockResponseState;
  output: () => string;
} {
  const state: MockResponseState = {
    chunks: [],
    ended: false,
    headers: {},
  };

  const response = {
    write(chunk: Buffer | string) {
      state.chunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf-8") : String(chunk));
      return true;
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) {
        state.chunks.push(Buffer.isBuffer(chunk) ? chunk.toString("utf-8") : String(chunk));
      }
      state.ended = true;
      return response;
    },
    writeHead(statusCode: number, headers?: Record<string, string>) {
      state.statusCode = statusCode;
      if (headers) {
        for (const [key, value] of Object.entries(headers)) {
          state.headers[key.toLowerCase()] = value;
        }
      }
      return response;
    },
    setHeader(name: string, value: string) {
      state.headers[name.toLowerCase()] = value;
    },
  } as unknown as http.ServerResponse;

  return {
    response,
    state,
    output: () => state.chunks.join(""),
  };
}

// Mock fetch responses for testing provider auth
export function mockFetch(
  responses: Record<string, { status: number; body: unknown }>
): void {
  global.fetch = vi.fn((url: string | URL) => {
    const urlString = typeof url === "string" ? url : url.toString();
    const mock = responses[urlString];

    if (!mock) {
      return Promise.resolve({
        ok: false,
        status: 404,
        text: () => Promise.resolve("Not Found"),
        json: () => Promise.resolve({}),
      } as Response);
    }

    const isOk = mock.status >= 200 && mock.status < 300;
    const bodyText = typeof mock.body === "string" ? mock.body : JSON.stringify(mock.body);

    return Promise.resolve({
      ok: isOk,
      status: mock.status,
      text: () => Promise.resolve(bodyText),
      json: () => Promise.resolve(mock.body),
      headers: new Headers({ "content-type": "application/json" }),
    } as Response);
  }) as unknown as typeof fetch;
}
