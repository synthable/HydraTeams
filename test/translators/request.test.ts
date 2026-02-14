import { describe, expect, it } from "vitest";
import { translateRequest } from "../../src/translators/request.js";
import {
  buildAnthropicRequest,
  buildAnthropicTool,
} from "../fixtures/anthropic.js";

describe("translateRequest", () => {
  it("clamps max_tokens for models with lower token caps", () => {
    const request = buildAnthropicRequest({
      max_tokens: 50000,
      messages: [{ role: "user", content: "hello" }],
    });

    const result = translateRequest(request, "gpt-4-turbo");

    expect(result.max_tokens).toBe(4096);
  });

  it("uses 16384 as default cap for unknown target models", () => {
    const request = buildAnthropicRequest({ max_tokens: 50000 });
    const result = translateRequest(request, "custom-model");

    expect(result.max_tokens).toBe(16384);
  });

  it("translates tool definitions", () => {
    const request = buildAnthropicRequest({
      tools: [buildAnthropicTool({ name: "Read", description: "Read file" })],
    });

    const result = translateRequest(request, "gpt-4o");

    expect(result.tools).toEqual([
      {
        type: "function",
        function: {
          name: "Read",
          description: "Read file",
          parameters: {
            type: "object",
            properties: {
              file_path: { type: "string" },
            },
            required: ["file_path"],
          },
        },
      },
    ]);
  });

  it("maps tool_choice values", () => {
    const base = buildAnthropicRequest();

    expect(
      translateRequest({ ...base, tool_choice: { type: "auto" } }, "gpt-4o").tool_choice
    ).toBe("auto");

    expect(
      translateRequest({ ...base, tool_choice: { type: "any" } }, "gpt-4o").tool_choice
    ).toBe("required");

    expect(
      translateRequest(
        { ...base, tool_choice: { type: "tool", name: "Read" } },
        "gpt-4o"
      ).tool_choice
    ).toEqual({ type: "function", function: { name: "Read" } });

    expect(
      translateRequest({ ...base, tool_choice: { type: "none" } }, "gpt-4o").tool_choice
    ).toBe("none");
  });
});
