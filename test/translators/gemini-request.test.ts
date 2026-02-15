import { describe, expect, it } from "vitest";
import { translateRequestToGemini } from "../../src/translators/gemini-request.js";
import {
  buildAnthropicRequest,
  buildAnthropicTool,
  buildAnthropicToolResultBlock,
  buildAnthropicToolUseBlock,
} from "../fixtures/anthropic.js";

describe("translateRequestToGemini", () => {
  it("uses the provided projectId", () => {
    const req = buildAnthropicRequest({
      messages: [{ role: "user", content: "hello gemini" }],
      stream: false,
    });

    const translated = translateRequestToGemini(
      req,
      "gemini-2.5-flash",
      "project-from-test"
    );

    expect(translated.project).toBe("project-from-test");
    expect(translated.model).toBe("gemini-2.5-flash");
  });

  it("preserves tool/function translation behavior", () => {
    const req = buildAnthropicRequest({
      tools: [buildAnthropicTool({ name: "ReadFile" })],
      messages: [
        {
          role: "assistant",
          content: [buildAnthropicToolUseBlock({ name: "ReadFile" })],
        },
        {
          role: "user",
          content: [buildAnthropicToolResultBlock({ tool_use_id: "toolu_1" })],
        },
      ],
    });

    const translated = translateRequestToGemini(
      req,
      "gemini-2.5-pro",
      "project-tools"
    );

    expect(translated.request.tools).toEqual([
      {
        functionDeclarations: [
          expect.objectContaining({
            name: "ReadFile",
          }),
        ],
      },
    ]);

    expect(translated.request.contents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "model",
          parts: expect.arrayContaining([
            expect.objectContaining({
              functionCall: expect.objectContaining({ name: "ReadFile" }),
            }),
          ]),
        }),
        expect.objectContaining({
          role: "user",
          parts: expect.arrayContaining([
            expect.objectContaining({
              functionResponse: expect.objectContaining({ name: "toolu_1" }),
            }),
          ]),
        }),
      ])
    );
  });

  it("keeps session_id and user_prompt_id generation", () => {
    const req = buildAnthropicRequest({
      messages: [{ role: "user", content: "id check" }],
    });

    const translated = translateRequestToGemini(req, "gemini-2.5-flash", "project-ids");

    expect(translated.request.session_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    expect(translated.user_prompt_id).toMatch(/########0$/);
    expect(translated.user_prompt_id).toContain(translated.request.session_id);
  });
});
