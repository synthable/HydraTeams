import type * as http from "node:http";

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
