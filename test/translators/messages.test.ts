import { describe, expect, it } from "vitest";
import { translateMessages } from "../../src/translators/messages.js";
import {
  buildAnthropicMessage,
  buildAnthropicSystemBlock,
  buildAnthropicTextBlock,
  buildAnthropicToolResultBlock,
  buildAnthropicToolUseBlock,
} from "../fixtures/anthropic.js";

describe("translateMessages", () => {
  it("translates system prompt from string and message text", () => {
    const result = translateMessages("system text", [
      buildAnthropicMessage({ role: "user", content: "hello" }),
    ]);

    expect(result).toEqual([
      { role: "system", content: "system text" },
      { role: "user", content: "hello" },
    ]);
  });

  it("translates system prompt block array", () => {
    const result = translateMessages(
      [buildAnthropicSystemBlock("line 1"), buildAnthropicSystemBlock("line 2")],
      [buildAnthropicMessage({ role: "user", content: "ping" })]
    );

    expect(result[0]).toEqual({ role: "system", content: "line 1\nline 2" });
  });

  it("maps assistant text and tool_use blocks to tool_calls", () => {
    const result = translateMessages(undefined, [
      buildAnthropicMessage({
        role: "assistant",
        content: [
          buildAnthropicTextBlock("I will read the file."),
          buildAnthropicToolUseBlock({ id: "toolu_42", name: "Read", input: { file_path: "/a.ts" } }),
        ],
      }),
    ]);

    expect(result).toEqual([
      {
        role: "assistant",
        content: "I will read the file.",
        tool_calls: [
          {
            id: "toolu_42",
            type: "function",
            function: {
              name: "Read",
              arguments: '{"file_path":"/a.ts"}',
            },
          },
        ],
      },
    ]);
  });

  it("maps user tool_result blocks to tool role messages and preserves other user text", () => {
    const result = translateMessages(undefined, [
      buildAnthropicMessage({
        role: "user",
        content: [
          buildAnthropicToolResultBlock({ tool_use_id: "toolu_1", content: "tool result output" }),
          buildAnthropicTextBlock("Thanks, continue."),
        ],
      }),
    ]);

    expect(result).toEqual([
      {
        role: "tool",
        tool_call_id: "toolu_1",
        content: "tool result output",
      },
      {
        role: "user",
        content: "Thanks, continue.",
      },
    ]);
  });
});
