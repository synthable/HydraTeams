import { describe, expect, it } from "vitest";
import { translateRequestToResponses } from "../../src/translators/request-responses.js";
import {
  buildAnthropicRequest,
  buildAnthropicSystemBlock,
  buildAnthropicTextBlock,
  buildAnthropicTool,
  buildAnthropicToolResultBlock,
  buildAnthropicToolUseBlock,
} from "../fixtures/anthropic.js";

describe("translateRequestToResponses", () => {
  it("extracts system instructions from string and block arrays", () => {
    const withString = translateRequestToResponses(
      buildAnthropicRequest({ system: "system string" }),
      "gpt-5-codex"
    );
    expect(withString.instructions).toBe("system string");

    const withBlocks = translateRequestToResponses(
      buildAnthropicRequest({
        system: [buildAnthropicSystemBlock("a"), buildAnthropicSystemBlock("b")],
      }),
      "gpt-5-codex"
    );
    expect(withBlocks.instructions).toBe("a\n\nb");
  });

  it("preserves mixed content ordering for function calls and outputs", () => {
    const request = buildAnthropicRequest({
      messages: [
        {
          role: "assistant",
          content: [
            buildAnthropicTextBlock("Before call."),
            buildAnthropicToolUseBlock({ id: "toolu_9", name: "Read", input: { file_path: "/a.ts" } }),
            buildAnthropicTextBlock("After call."),
          ],
        },
      ],
    });

    const result = translateRequestToResponses(request, "gpt-5-codex");

    expect(result.input).toEqual([
      { type: "message", role: "assistant", content: "Before call." },
      {
        type: "function_call",
        id: "fc_toolu_9",
        call_id: "toolu_9",
        name: "Read",
        arguments: '{"file_path":"/a.ts"}',
      },
      { type: "message", role: "assistant", content: "After call." },
    ]);
  });

  it("serializes tool_result output and defaults tool_choice to auto", () => {
    const request = buildAnthropicRequest({
      messages: [
        {
          role: "user",
          content: [
            buildAnthropicToolResultBlock({
              tool_use_id: "toolu_10",
              content: [buildAnthropicTextBlock("line 1"), buildAnthropicTextBlock("line 2")],
            }),
          ],
        },
      ],
      tools: [buildAnthropicTool()],
      tool_choice: undefined,
    });

    const result = translateRequestToResponses(request, "gpt-5-codex");

    expect(result.tool_choice).toBe("auto");
    expect(result.input).toEqual([
      {
        type: "function_call_output",
        call_id: "toolu_10",
        output: "line 1line 2",
      },
    ]);
  });
});
