import { describe, expect, it } from "vitest";
import { translateResponsesStream } from "../../src/translators/response-responses.js";
import { buildResponsesEvent } from "../fixtures/openai.js";
import { createSSEStream, parseSSEOutput } from "../fixtures/sse.js";
import { createMockServerResponse } from "../mocks/http.js";

describe("translateResponsesStream", () => {
  it("maps response.created + text events + completed to Anthropic SSE", async () => {
    const upstream = createSSEStream([
      { event: "response.created", data: buildResponsesEvent("response.created", { response: { id: "resp_1" } }) },
      {
        event: "response.output_item.added",
        data: buildResponsesEvent("response.output_item.added", {
          item: { type: "message", id: "msg_1", role: "assistant" },
        }),
      },
      {
        event: "response.content_part.added",
        data: buildResponsesEvent("response.content_part.added", {
          part: { type: "output_text", text: "" },
          content_index: 0,
        }),
      },
      {
        event: "response.output_text.delta",
        data: buildResponsesEvent("response.output_text.delta", {
          delta: "Hello",
          content_index: 0,
        }),
      },
      {
        event: "response.output_text.done",
        data: buildResponsesEvent("response.output_text.done", {
          content_index: 0,
        }),
      },
      {
        event: "response.completed",
        data: buildResponsesEvent("response.completed", {
          response: {
            status: "completed",
            output: [{ type: "message" }],
            usage: { input_tokens: 3, output_tokens: 4 },
          },
        }),
      },
    ]);

    const { response, output } = createMockServerResponse();
    await translateResponsesStream(upstream, response, "claude-spoof");

    const events = parseSSEOutput(output());

    expect(events[0]).toEqual(
      expect.objectContaining({
        event: "message_start",
        data: expect.objectContaining({
          message: expect.objectContaining({
            id: "resp_1",
            model: "claude-spoof",
          }),
        }),
      })
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        event: "content_block_start",
        data: expect.objectContaining({
          content_block: { type: "text", text: "" },
        }),
      })
    );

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
          usage: { input_tokens: 3, output_tokens: 4 },
        }),
      })
    );

    expect(events.at(-1)).toEqual({
      event: "message_stop",
      data: { type: "message_stop" },
    });
  });

  it("maps function call arguments events to tool_use content blocks", async () => {
    const upstream = createSSEStream([
      { event: "response.created", data: buildResponsesEvent("response.created", { response: { id: "resp_2" } }) },
      {
        event: "response.output_item.added",
        data: buildResponsesEvent("response.output_item.added", {
          output_index: 0,
          item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "Read" },
        }),
      },
      {
        event: "response.function_call_arguments.delta",
        data: buildResponsesEvent("response.function_call_arguments.delta", {
          output_index: 0,
          delta: '{"file_path":"/a.ts"}',
        }),
      },
      {
        event: "response.function_call_arguments.done",
        data: buildResponsesEvent("response.function_call_arguments.done", {
          output_index: 0,
        }),
      },
      {
        event: "response.completed",
        data: buildResponsesEvent("response.completed", {
          response: {
            status: "completed",
            output: [{ type: "function_call" }],
            usage: { input_tokens: 10, output_tokens: 2 },
          },
        }),
      },
    ]);

    const { response, output } = createMockServerResponse();
    await translateResponsesStream(upstream, response, "claude-spoof");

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

  it("ignores irrelevant events without breaking stream translation", async () => {
    const upstream = createSSEStream([
      {
        event: "response.in_progress",
        data: buildResponsesEvent("response.in_progress", {
          response: { id: "resp_3", status: "in_progress" },
        }),
      },
      { event: "response.created", data: buildResponsesEvent("response.created", { response: { id: "resp_3" } }) },
      {
        event: "response.completed",
        data: buildResponsesEvent("response.completed", {
          response: {
            status: "completed",
            output: [{ type: "message" }],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        }),
      },
    ]);

    const { response, output } = createMockServerResponse();
    await expect(translateResponsesStream(upstream, response, "claude-spoof")).resolves.toBeUndefined();

    const events = parseSSEOutput(output());
    expect(events).toContainEqual(
      expect.objectContaining({
        event: "message_start",
      })
    );
    expect(events.at(-1)).toEqual({
      event: "message_stop",
      data: { type: "message_stop" },
    });
  });
});
