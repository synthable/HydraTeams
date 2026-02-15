import type { ServerResponse } from "node:http";

// ─── Gemini Native API Response Types ──────────────────────────────────────

interface GeminiPart {
  text?: string;
  functionCall?: {
    name: string;
    args: Record<string, unknown>;
  };
}

interface GeminiCandidate {
  content?: {
    parts: GeminiPart[];
    role: string;
  };
  finishReason?: "STOP" | "MAX_TOKENS" | "SAFETY" | "RECITATION" | "OTHER";
}

interface GeminiStreamChunk {
  candidates?: GeminiCandidate[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

// ─── Stream Translator ─────────────────────────────────────────────────────

/**
 * Translate Gemini's native streaming response to Anthropic Messages API format.
 */
export async function translateGeminiStream(
  body: ReadableStream<Uint8Array>,
  res: ServerResponse,
  spoofModel: string
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const messageId = `msg_${Date.now()}`;

  let buffer = "";
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let currentToolUseId = "";
  let currentToolName = "";
  let stopReason: string | null = null;

  try {
    // Send initial message_start event
    res.write(`event: message_start\ndata: ${JSON.stringify({
      type: "message_start",
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        content: [],
        model: spoofModel,
        stop_reason: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    })}\n\n`);

    // Send content_block_start for text
    res.write(`event: content_block_start\ndata: ${JSON.stringify({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    })}\n\n`);

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.trim() || line.startsWith("data: [DONE]")) continue;

        // Gemini streams JSON objects separated by newlines
        let chunk: GeminiStreamChunk;
        try {
          chunk = JSON.parse(line) as GeminiStreamChunk;
        } catch {
          continue;
        }

        const candidate = chunk.candidates?.[0];
        if (!candidate?.content) continue;

        // Handle usage metadata
        if (chunk.usageMetadata) {
          totalInputTokens = chunk.usageMetadata.promptTokenCount || 0;
          totalOutputTokens = chunk.usageMetadata.candidatesTokenCount || 0;
        }

        // Handle finish reason
        if (candidate.finishReason) {
          stopReason =
            candidate.finishReason === "MAX_TOKENS" ? "max_tokens" :
            candidate.finishReason === "STOP" ? "end_turn" :
            "end_turn";
        }

        // Process parts
        for (const part of candidate.content.parts) {
          if (part.text) {
            // Text delta
            res.write(`event: content_block_delta\ndata: ${JSON.stringify({
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: part.text },
            })}\n\n`);
          } else if (part.functionCall) {
            // Tool use
            if (!currentToolUseId) {
              currentToolUseId = `toolu_${Date.now()}`;
              currentToolName = part.functionCall.name;

              // End text block
              res.write(`event: content_block_stop\ndata: ${JSON.stringify({
                type: "content_block_stop",
                index: 0,
              })}\n\n`);

              // Start tool use block
              res.write(`event: content_block_start\ndata: ${JSON.stringify({
                type: "content_block_start",
                index: 1,
                content_block: {
                  type: "tool_use",
                  id: currentToolUseId,
                  name: currentToolName,
                  input: {},
                },
              })}\n\n`);
            }

            // Send tool input delta
            res.write(`event: content_block_delta\ndata: ${JSON.stringify({
              type: "content_block_delta",
              index: 1,
              delta: {
                type: "input_json_delta",
                partial_json: JSON.stringify(part.functionCall.args),
              },
            })}\n\n`);
          }
        }
      }
    }

    // End content blocks
    if (currentToolUseId) {
      res.write(`event: content_block_stop\ndata: ${JSON.stringify({
        type: "content_block_stop",
        index: 1,
      })}\n\n`);
    } else {
      res.write(`event: content_block_stop\ndata: ${JSON.stringify({
        type: "content_block_stop",
        index: 0,
      })}\n\n`);
    }

    // Send message_delta with usage
    res.write(`event: message_delta\ndata: ${JSON.stringify({
      type: "message_delta",
      delta: { stop_reason: stopReason || "end_turn" },
      usage: { output_tokens: totalOutputTokens },
    })}\n\n`);

    // Send message_stop
    res.write(`event: message_stop\ndata: ${JSON.stringify({
      type: "message_stop",
    })}\n\n`);

  } finally {
    reader.releaseLock();
    res.end();
  }
}
