import type {
  AnthropicMessage,
  AnthropicRequest,
  AnthropicSystemBlock,
  AnthropicTextBlock,
  AnthropicTool,
  AnthropicToolResultBlock,
  AnthropicToolUseBlock,
} from "../../src/translators/types.js";

export function buildAnthropicSystemBlock(
  text = "system prompt"
): AnthropicSystemBlock {
  return {
    type: "text",
    text,
  };
}

export function buildAnthropicTextBlock(text = "hello"): AnthropicTextBlock {
  return {
    type: "text",
    text,
  };
}

export function buildAnthropicToolUseBlock(
  overrides: Partial<AnthropicToolUseBlock> = {}
): AnthropicToolUseBlock {
  return {
    type: "tool_use",
    id: "toolu_1",
    name: "Read",
    input: { file_path: "/tmp/file.txt" },
    ...overrides,
  };
}

export function buildAnthropicToolResultBlock(
  overrides: Partial<AnthropicToolResultBlock> = {}
): AnthropicToolResultBlock {
  return {
    type: "tool_result",
    tool_use_id: "toolu_1",
    content: "tool output",
    ...overrides,
  };
}

export function buildAnthropicMessage(
  overrides: Partial<AnthropicMessage> = {}
): AnthropicMessage {
  return {
    role: "user",
    content: "hello",
    ...overrides,
  };
}

export function buildAnthropicTool(
  overrides: Partial<AnthropicTool> = {}
): AnthropicTool {
  return {
    name: "Read",
    description: "Read file",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string" },
      },
      required: ["file_path"],
    },
    ...overrides,
  };
}

export function buildAnthropicRequest(
  overrides: Partial<AnthropicRequest> = {}
): AnthropicRequest {
  return {
    model: "claude-sonnet-4-5-20250929",
    max_tokens: 4096,
    stream: true,
    messages: [buildAnthropicMessage()],
    ...overrides,
  };
}
