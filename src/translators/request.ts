import type {
  AnthropicRequest,
  AnthropicTool,
  AnthropicToolChoice,
  OpenAIRequest,
  OpenAITool,
  OpenAIToolChoice,
} from "./types.js";
import { translateMessages } from "./messages.js";

// Maximum output tokens per model.
// These are safe upper bounds — some models accept higher values but return 400
// if you ask for more than they support. Unknown models fall back to 16384.
const MAX_OUTPUT_TOKENS: Record<string, number> = {
  // ─── OpenAI ───────────────────────────────────────────────
  "gpt-4o": 16384,
  "gpt-4o-mini": 16384,
  "gpt-4-turbo": 4096,
  "o3-mini": 16384,
  "o3": 16384,
  "o4-mini": 16384,

  // ─── Gemini ───────────────────────────────────────────────
  // Via Google's OpenAI-compatible endpoint, max_tokens maps to
  // maxOutputTokens. Values are per Google's published limits.
  "gemini-2.0-flash": 8192,
  "gemini-2.0-flash-lite": 8192,
  "gemini-1.5-flash": 8192,
  "gemini-1.5-flash-8b": 8192,
  "gemini-1.5-pro": 8192,
  "gemini-2.5-flash-preview-04-17": 65536,
  "gemini-2.5-pro-preview-03-25": 65536,
  "gemini-2.5-pro": 65536,
  "gemini-2.5-flash": 65536,

  // ─── Ollama (local) ───────────────────────────────────────
  // Most Ollama models have no hard cap via API; 4096 is a conservative default.
  // Users can override with --max-tokens if they need more.
};

/**
 * Translate a full Anthropic Messages API request to an OpenAI Chat Completions API request.
 */
export function translateRequest(
  req: AnthropicRequest,
  targetModel: string
): OpenAIRequest {
  const knownMax = MAX_OUTPUT_TOKENS[targetModel];
  // If we know the model's limit, clamp to it.
  // If unknown, use whatever Claude Code requested (capped at 65536 to avoid obvious mistakes).
  const maxTokens = knownMax !== undefined
    ? Math.min(req.max_tokens || 4096, knownMax)
    : Math.min(req.max_tokens || 4096, 65536);

  const result: OpenAIRequest = {
    model: targetModel,
    messages: translateMessages(req.system, req.messages),
    max_tokens: maxTokens,
    temperature: req.temperature,
    stream: true,
    stream_options: { include_usage: true },
  };

  if (req.tools && req.tools.length > 0) {
    result.tools = req.tools.map(translateToolDef);
  }

  const toolChoice = translateToolChoice(req.tool_choice);
  if (toolChoice !== undefined) {
    result.tool_choice = toolChoice;
  }

  return result;
}

/**
 * Translate an Anthropic tool definition to an OpenAI function tool definition.
 *
 * Anthropic: { name, description, input_schema }
 * OpenAI:    { type: "function", function: { name, description, parameters } }
 */
function translateToolDef(tool: AnthropicTool): OpenAITool {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description || "",
      parameters: tool.input_schema,
    },
  };
}

/**
 * Translate Anthropic tool_choice to OpenAI tool_choice.
 *
 * auto → "auto"
 * any  → "required"
 * tool → { type: "function", function: { name } }
 * none → "none"
 */
function translateToolChoice(
  choice?: AnthropicToolChoice
): OpenAIToolChoice | undefined {
  if (!choice) return undefined;
  switch (choice.type) {
    case "auto":
      return "auto";
    case "any":
      return "required";
    case "tool":
      return { type: "function", function: { name: choice.name } };
    case "none":
      return "none";
    default:
      return undefined;
  }
}
