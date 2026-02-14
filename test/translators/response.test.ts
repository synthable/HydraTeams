import { describe, expect, it, vi } from "vitest";
import { translateStream } from "../../src/translators/response.js";
import { buildOpenAIStreamChunk } from "../fixtures/openai.js";
import { createSSEStream, parseSSEOutput } from "../fixtures/sse.js";
import { createMockServerResponse } from "../mocks/http.js";

describe("translateStream", () => {
  it("translates text deltas and stop reason to Anthropic SSE", async () => {
    const upstream = createSSEStream([
      {
        data: buildOpenAIStreamChunk({
          choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: null }],
        }),
      },
      {
        data: buildOpenAIStreamChunk({
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
        }),
      },
      { rawData: "[DONE]" },
    ]);

    const { response, output } = createMockServerResponse();
    await translateStream(upstream, response, "claude-spoof");

    const events = parseSSEOutput(output());

    expect(events[0].event).toBe("message_start");
    expect(events[0].data).toMatchObject({
      message: {
        id: expect.stringMatching(/^msg_/),
        model: "claude-spoof",
      },
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        event: "content_block_delta",
        data: expect.objectContaining({
          delta: { type: "text_delta", text: "Hello" },
        }),
      })
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        event: "message_delta",
        data: expect.objectContaining({
          delta: { stop_reason: "end_turn" },
          usage: { input_tokens: 0, output_tokens: 7 },
        }),
      })
    );

    expect(events.at(-1)).toEqual({
      event: "message_stop",
      data: { type: "message_stop" },
    });
  });

  it("translates tool call start and argument deltas", async () => {
    const upstream = createSSEStream([
      {
        data: buildOpenAIStreamChunk({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    type: "function",
                    function: { name: "Read" },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        }),
      },
      {
        data: buildOpenAIStreamChunk({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: { arguments: '{"file_path":"/a.ts"}' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        }),
      },
      {
        data: buildOpenAIStreamChunk({
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        }),
      },
      { rawData: "[DONE]" },
    ]);

    const { response, output } = createMockServerResponse();
    await translateStream(upstream, response, "claude-spoof");

    const events = parseSSEOutput(output());

    expect(events).toContainEqual(
      expect.objectContaining({
        event: "content_block_start",
        data: expect.objectContaining({
          content_block: expect.objectContaining({
            type: "tool_use",
            id: "call_1",
            name: "Read",
          }),
        }),
      })
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        event: "content_block_delta",
        data: expect.objectContaining({
          delta: {
            type: "input_json_delta",
            partial_json: '{"file_path":"/a.ts"}',
          },
        }),
      })
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        event: "message_delta",
        data: expect.objectContaining({
          delta: { stop_reason: "tool_use" },
        }),
      })
    );
  });

  it("skips malformed upstream chunks without crashing", async () => {
    const upstream = createSSEStream([
      { rawData: "{not-json" },
      {
        data: buildOpenAIStreamChunk({
          choices: [{ index: 0, delta: {}, finish_reason: "length" }],
        }),
      },
      { rawData: "[DONE]" },
    ]);

    const { response, output } = createMockServerResponse();

    await expect(translateStream(upstream, response, "claude-spoof")).resolves.toBeUndefined();

    const events = parseSSEOutput(output());
    expect(events).toContainEqual(
      expect.objectContaining({
        event: "message_delta",
        data: expect.objectContaining({
          delta: { stop_reason: "max_tokens" },
        }),
      })
    );
    expect(events.at(-1)).toEqual({
      event: "message_stop",
      data: { type: "message_stop" },
    });
  });
});
