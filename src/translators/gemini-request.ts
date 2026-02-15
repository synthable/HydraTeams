import { randomUUID } from "node:crypto";
import type { AnthropicRequest } from "./types.js";

// ─── Cloud Code Assist API Types ───────────────────────────────────────────

interface Part {
  text?: string;
  functionCall?: {
    name: string;
    args: Record<string, unknown>;
  };
  functionResponse?: {
    name: string;
    response: Record<string, unknown>;
  };
}

interface Content {
  role?: string;
  parts?: Part[];
}

interface FunctionDeclaration {
  name: string;
  description: string;
  parameters: {
    type: string;
    properties: Record<string, unknown>;
    required?: string[];
  };
}

interface CloudCodeRequest {
  model: string;
  project: string;
  user_prompt_id: string;
  request: {
    contents: Content[];
    systemInstruction?: Content;
    generationConfig?: {
      maxOutputTokens?: number;
      temperature?: number;
      topP?: number;
      topK?: number;
      responseMimeType?: string;
      responseJsonSchema?: Record<string, unknown>;
      thinkingConfig?: {
        thinkingBudget?: number;
      };
    };
    tools?: Array<{
      functionDeclarations: FunctionDeclaration[];
    }>;
    session_id: string;
  };
}

// ─── Translator ────────────────────────────────────────────────────────────

/**
 * Translate Anthropic Messages API request to Cloud Code Assist API format.
 */
export function translateRequestToGemini(
  req: AnthropicRequest,
  targetModel: string,
  projectId: string
): CloudCodeRequest {
  const contents: Content[] = [];

  // Messages
  for (const msg of req.messages || []) {
    const parts: Part[] = [];

    if (typeof msg.content === "string") {
      parts.push({ text: msg.content });
    } else if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.type === "text") {
          parts.push({ text: block.text });
        } else if (block.type === "tool_use") {
          parts.push({
            functionCall: {
              name: block.name,
              args: block.input as Record<string, unknown>,
            },
          });
        } else if (block.type === "tool_result") {
          parts.push({
            functionResponse: {
              name: block.tool_use_id,
              response: { result: block.content },
            },
          });
        }
      }
    }

    contents.push({
      role: msg.role === "assistant" ? "model" : "user",
      parts,
    });
  }

  // Generate session ID (UUID) and user_prompt_id (UUID + "########0" suffix)
  const sessionId = randomUUID();
  const userPromptId = `${sessionId}########0`;

  // Build request object
  const request: CloudCodeRequest["request"] = {
    contents,
    generationConfig: {
      temperature: req.temperature ?? 0,
      topP: 1,
      maxOutputTokens: req.max_tokens || 4096,
    },
    session_id: sessionId,
  };

  // System instruction
  if (req.system) {
    const systemText = typeof req.system === "string"
      ? req.system
      : req.system.map(block => block.text || "").join("\n");

    if (systemText) {
      request.systemInstruction = {
        parts: [{ text: systemText }],
      };
    }
  }

  // Tools
  if (req.tools && req.tools.length > 0) {
    const functionDeclarations: FunctionDeclaration[] = [];

    for (const tool of req.tools) {
      functionDeclarations.push({
        name: tool.name,
        description: tool.description || "",
        parameters: tool.input_schema as {
          type: string;
          properties: Record<string, unknown>;
          required?: string[];
        },
      });
    }

    request.tools = [{ functionDeclarations }];
  }

  // Return Cloud Code Assist wrapper format
  return {
    model: targetModel,
    project: projectId,
    user_prompt_id: userPromptId,
    request,
  };
}
