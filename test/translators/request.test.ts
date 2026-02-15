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

  it("uses request max_tokens for unknown models (capped at 65536)", () => {
    const request = buildAnthropicRequest({ max_tokens: 32000 });
    const result = translateRequest(request, "custom-model");

    expect(result.max_tokens).toBe(32000);
  });

  it("caps unknown models at 65536 to prevent mistakes", () => {
    const request = buildAnthropicRequest({ max_tokens: 100000 });
    const result = translateRequest(request, "custom-model");

    expect(result.max_tokens).toBe(65536);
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

  describe("model-specific max_tokens", () => {
    it("respects Gemini 2.5 high token limits (65536)", () => {
      const request = buildAnthropicRequest({ max_tokens: 50000 });
      const result = translateRequest(request, "gemini-2.5-pro");

      expect(result.max_tokens).toBe(50000);
    });

    it("clamps Gemini 2.5 beyond 65536", () => {
      const request = buildAnthropicRequest({ max_tokens: 100000 });
      const result = translateRequest(request, "gemini-2.5-pro");

      expect(result.max_tokens).toBe(65536);
    });

    it("clamps Gemini 2.0 to 8192", () => {
      const request = buildAnthropicRequest({ max_tokens: 20000 });
      const result = translateRequest(request, "gemini-2.0-flash");

      expect(result.max_tokens).toBe(8192);
    });

    it("respects OpenAI o3-mini limits", () => {
      const request = buildAnthropicRequest({ max_tokens: 10000 });
      const result = translateRequest(request, "o3-mini");

      expect(result.max_tokens).toBe(10000);
    });

    it("clamps OpenAI o3-mini at 16384", () => {
      const request = buildAnthropicRequest({ max_tokens: 20000 });
      const result = translateRequest(request, "o3-mini");

      expect(result.max_tokens).toBe(16384);
    });
  });
});
