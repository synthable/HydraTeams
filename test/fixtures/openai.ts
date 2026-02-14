import type { OpenAIStreamChunk } from "../../src/translators/types.js";

export interface ResponsesEvent {
  type: string;
  response?: {
    id?: string;
    model?: string;
    status?: string;
    output?: Array<{ type: string }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
    };
    status_details?: {
      reason?: string;
    };
  };
  output_index?: number;
  content_index?: number;
  item?: {
    id?: string;
    type: string;
    role?: string;
    call_id?: string;
    name?: string;
    status?: string;
  };
  part?: {
    type: string;
    text?: string;
  };
  delta?: string;
}

export function buildOpenAIStreamChunk(
  overrides: Partial<OpenAIStreamChunk> = {}
): OpenAIStreamChunk {
  const base: OpenAIStreamChunk = {
    id: "chatcmpl_1",
    object: "chat.completion.chunk",
    created: 1,
    model: "gpt-4o",
    choices: [
      {
        index: 0,
        delta: {},
        finish_reason: null,
      },
    ],
  };

  return {
    ...base,
    ...overrides,
    choices: overrides.choices ?? base.choices,
    usage: overrides.usage,
  };
}

export function buildResponsesEvent(
  type: string,
  overrides: Omit<ResponsesEvent, "type"> = {}
): ResponsesEvent {
  return {
    type,
    ...overrides,
  };
}
