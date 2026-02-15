import { beforeEach, describe, expect, it, vi } from "vitest";

function buildAccessToken(payload: Record<string, unknown>): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `header.${encodedPayload}.sig`;
}

function mockProcessExit(): ReturnType<typeof vi.spyOn> {
  return vi
    .spyOn(process, "exit")
    .mockImplementation(((code?: string | number | null | undefined) => {
      throw new Error(`process.exit:${String(code ?? "")}`);
    }) as never);
}

async function loadConfigWithAuthJson(authJson?: string): Promise<(args: string[]) => unknown> {
  vi.resetModules();

  vi.doMock("node:os", () => ({
    homedir: () => "/home/test",
  }));

  vi.doMock("node:fs", () => ({
    readFileSync: vi.fn(() => {
      if (authJson === undefined) {
        throw new Error("ENOENT");
      }
      return authJson;
    }),
  }));

  const mod = await import("../../src/config.js");
  return mod.loadConfig;
}

describe("loadConfig", () => {
  beforeEach(() => {
    delete process.env.HYDRA_PROXY_PORT;
    delete process.env.HYDRA_TARGET_MODEL;
    delete process.env.HYDRA_TARGET_PROVIDER;
    delete process.env.HYDRA_SPOOF_MODEL;
    delete process.env.HYDRA_PASSTHROUGH;
    delete process.env.OPENAI_API_KEY;
  });

  it("parses CLI args and env defaults", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    const loadConfig = await loadConfigWithAuthJson();

    const result = loadConfig(["--model", "gpt-4o"]) as {
      port: number;
      targetModel: string;
      targetProvider: string;
      spoofModel: string;
      passthroughModels: string[];
      openaiApiKey: string;
    };

    expect(result.port).toBe(3456);
    expect(result.targetModel).toBe("gpt-4o");
    expect(result.targetProvider).toBe("openai");
    expect(result.spoofModel).toBe("claude-sonnet-4-5-20250929");
    expect(result.passthroughModels).toEqual([]);
    expect(result.openaiApiKey).toBe("sk-test");
  });

  it("handles passthrough flag forms", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    const loadConfig = await loadConfigWithAuthJson();

    const wildcard = loadConfig(["--model", "gpt-4o", "--passthrough"]) as {
      passthroughModels: string[];
    };
    const lead = loadConfig(["--model", "gpt-4o", "--passthrough", "lead"]) as {
      passthroughModels: string[];
    };
    const list = loadConfig(["--model", "gpt-4o", "--passthrough", "claude-a,claude-b"]) as {
      passthroughModels: string[];
    };

    expect(wildcard.passthroughModels).toEqual(["*"]);
    expect(lead.passthroughModels).toEqual(["lead"]);
    expect(list.passthroughModels).toEqual(["claude-a", "claude-b"]);
  });

  it("uses codex auth fallback for OpenAI when OPENAI_API_KEY is missing", async () => {
    const token = buildAccessToken({
      "https://api.openai.com/auth": {
        chatgpt_account_id: "acct_123",
        chatgpt_plan_type: "plus",
      },
    });
    const authJson = JSON.stringify({ tokens: { access_token: token } });
    const loadConfig = await loadConfigWithAuthJson(authJson);

    const result = loadConfig(["--model", "gpt-4o", "--provider", "openai"]) as {
      openaiApiKey: string;
    };

    expect(result.openaiApiKey).toBe(token);
  });

  it("exits when chatgpt provider has no codex auth", async () => {
    const loadConfig = await loadConfigWithAuthJson();
    const exitSpy = mockProcessExit();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => {
      loadConfig(["--model", "gpt-5-codex", "--provider", "chatgpt"]);
    }).toThrow("process.exit:1");

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith("Error: No codex auth found. Run: codex --login");
  });

  it("exits when model is missing", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    const loadConfig = await loadConfigWithAuthJson();
    const exitSpy = mockProcessExit();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => {
      loadConfig([]);
    }).toThrow("process.exit:1");

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith("Error: --model is required (e.g., --model gpt-5.3-codex)");
  });

  describe("new providers", () => {
    it("accepts gemini provider without pre-loaded auth", async () => {
      const loadConfig = await loadConfigWithAuthJson();

      const result = loadConfig([
        "--model", "gemini-2.0-flash",
        "--provider", "gemini",
      ]) as {
        targetProvider: string;
        openaiApiKey: string;
      };

      expect(result.targetProvider).toBe("gemini");
      expect(result.openaiApiKey).toBe("");
    });

    it("accepts google provider and aliases to gemini", async () => {
      const loadConfig = await loadConfigWithAuthJson();

      const result = loadConfig([
        "--model", "gemini-2.0-flash",
        "--provider", "google",
      ]) as {
        targetProvider: string;
      };

      expect(result.targetProvider).toBe("gemini");
    });

    it("accepts ollama provider without auth", async () => {
      const loadConfig = await loadConfigWithAuthJson();
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      const result = loadConfig([
        "--model", "llama3",
        "--provider", "ollama",
      ]) as {
        targetProvider: string;
        openaiApiKey: string;
        targetUrl?: string;
      };

      expect(result.targetProvider).toBe("ollama");
      expect(result.openaiApiKey).toBe("");
      expect(logSpy).toHaveBeenCalledWith(
        "Note: Ollama provider — defaulting to http://localhost:11434/v1/chat/completions"
      );
    });

    it("ollama with custom target-url does not log default message", async () => {
      const loadConfig = await loadConfigWithAuthJson();
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

      const result = loadConfig([
        "--model", "llama3",
        "--provider", "ollama",
        "--target-url", "http://custom:8080/v1/chat/completions",
      ]) as {
        targetProvider: string;
        targetUrl?: string;
      };

      expect(result.targetProvider).toBe("ollama");
      expect(result.targetUrl).toBe("http://custom:8080/v1/chat/completions");
      expect(logSpy).not.toHaveBeenCalled();
    });
  });
});
