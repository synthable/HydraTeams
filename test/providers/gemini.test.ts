import { beforeEach, describe, expect, it, vi } from "vitest";

describe("gemini provider", () => {
  function mockFreshOAuthCreds(accessToken = "access_token"): void {
    const futureExpiry = Date.now() + 3600_000;
    const credsJson = JSON.stringify({
      access_token: accessToken,
      refresh_token: "refresh_abc",
      scope: "https://www.googleapis.com/auth/cloud-platform",
      token_type: "Bearer",
      expiry_date: futureExpiry,
    });

    vi.doMock("node:os", () => ({ homedir: () => "/home/test" }));
    vi.doMock("node:fs", () => ({
      readFileSync: vi.fn(() => credsJson),
    }));
  }

  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  beforeEach(() => {
    vi.resetModules();
  });

  describe("getGeminiToken", () => {
    it("uses access token from creds file if fresh", async () => {
      const futureExpiry = Date.now() + 3600_000;
      const credsJson = JSON.stringify({
        access_token: "access_cached",
        refresh_token: "refresh_abc",
        scope: "https://www.googleapis.com/auth/cloud-platform",
        token_type: "Bearer",
        expiry_date: futureExpiry,
      });

      vi.doMock("node:os", () => ({ homedir: () => "/home/test" }));
      vi.doMock("node:fs", () => ({
        readFileSync: vi.fn(() => credsJson),
      }));

      const { getGeminiToken } = await import("../../src/providers/gemini.js");
      const token = await getGeminiToken();

      expect(token).toBe("access_cached");
    });

    it("throws when token is expired", async () => {
      const pastExpiry = Date.now() - 1000;
      const credsJson = JSON.stringify({
        access_token: "access_stale",
        refresh_token: "refresh_abc",
        scope: "https://www.googleapis.com/auth/cloud-platform",
        token_type: "Bearer",
        expiry_date: pastExpiry,
      });

      vi.doMock("node:os", () => ({ homedir: () => "/home/test" }));
      vi.doMock("node:fs", () => ({
        readFileSync: vi.fn(() => credsJson),
      }));

      const { getGeminiToken } = await import("../../src/providers/gemini.js");

      await expect(getGeminiToken()).rejects.toThrow(
        /Gemini access token has expired/
      );
    });

    it("throws when OAuth creds file not found", async () => {
      vi.doMock("node:os", () => ({ homedir: () => "/home/test" }));
      vi.doMock("node:fs", () => ({
        readFileSync: vi.fn(() => {
          throw new Error("ENOENT");
        }),
      }));

      const { getGeminiToken } = await import("../../src/providers/gemini.js");

      await expect(getGeminiToken()).rejects.toThrow(
        "No Gemini CLI auth found"
      );
    });

    it("caches token in-process", async () => {
      const futureExpiry = Date.now() + 3600_000;
      const credsJson = JSON.stringify({
        access_token: "access_cached",
        refresh_token: "refresh_abc",
        scope: "https://www.googleapis.com/auth/cloud-platform",
        token_type: "Bearer",
        expiry_date: futureExpiry,
      });

      const readFileSpy = vi.fn(() => credsJson);
      vi.doMock("node:os", () => ({ homedir: () => "/home/test" }));
      vi.doMock("node:fs", () => ({
        readFileSync: readFileSpy,
      }));

      const { getGeminiToken } = await import("../../src/providers/gemini.js");

      const token1 = await getGeminiToken();
      expect(token1).toBe("access_cached");

      // Second call should use in-process cache, no additional file read
      const token2 = await getGeminiToken();
      expect(token2).toBe("access_cached");
      expect(readFileSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("getGeminiAuthHeaders", () => {
    it("returns Bearer authorization with OAuth token", async () => {
      const futureExpiry = Date.now() + 3600_000;
      const credsJson = JSON.stringify({
        access_token: "access_oauth",
        refresh_token: "refresh_abc",
        scope: "https://www.googleapis.com/auth/cloud-platform",
        token_type: "Bearer",
        expiry_date: futureExpiry,
      });

      vi.doMock("node:os", () => ({ homedir: () => "/home/test" }));
      vi.doMock("node:fs", () => ({
        readFileSync: vi.fn(() => credsJson),
      }));

      const { getGeminiAuthHeaders } = await import("../../src/providers/gemini.js");
      const headers = await getGeminiAuthHeaders();

      expect(headers).toEqual({ Authorization: "Bearer access_oauth" });
    });
  });

  describe("getGeminiProjectId", () => {
    it("omits cloudaicompanionProject for free-tier onboarding", async () => {
      process.env.GOOGLE_CLOUD_PROJECT = "env-project";
      mockFreshOAuthCreds();

      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith(":loadCodeAssist")) {
          return jsonResponse(200, {
            allowedTiers: [{ id: "free-tier", isDefault: true }],
          });
        }

        if (url.endsWith(":onboardUser")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          expect(body.cloudaicompanionProject).toBeUndefined();
          return jsonResponse(200, {
            done: true,
            response: { cloudaicompanionProject: { id: "managed-project" } },
          });
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getGeminiProjectId } = await import("../../src/providers/gemini.js");
      await expect(getGeminiProjectId()).resolves.toBe("managed-project");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("falls back to legacy tier when no default tier is provided", async () => {
      process.env.GOOGLE_CLOUD_PROJECT = "env-project";
      mockFreshOAuthCreds();

      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith(":loadCodeAssist")) {
          return jsonResponse(200, {
            allowedTiers: [{ id: "paid-tier" }],
          });
        }

        if (url.endsWith(":onboardUser")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          expect(body.tierId).toBe("legacy-tier");
          return jsonResponse(200, {
            done: true,
            response: { cloudaicompanionProject: { id: "legacy-project" } },
          });
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getGeminiProjectId } = await import("../../src/providers/gemini.js");
      await expect(getGeminiProjectId()).resolves.toBe("legacy-project");
    });

    it("deduplicates concurrent first-time discovery requests", async () => {
      mockFreshOAuthCreds();

      let resolveLoad!: (value: Response) => void;
      const loadPromise = new Promise<Response>((resolve) => {
        resolveLoad = resolve;
      });

      const fetchMock = vi.fn((url: string) => {
        if (url.endsWith(":loadCodeAssist")) {
          return loadPromise;
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getGeminiProjectId } = await import("../../src/providers/gemini.js");

      const p1 = getGeminiProjectId();
      const p2 = getGeminiProjectId();

      resolveLoad(
        jsonResponse(200, {
          currentTier: { id: "free-tier" },
          cloudaicompanionProject: "project-from-server",
        })
      );

      const [project1, project2] = await Promise.all([p1, p2]);
      expect(project1).toBe("project-from-server");
      expect(project2).toBe("project-from-server");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("fails fast for non-free onboarding when no project is configured", async () => {
      delete process.env.GOOGLE_CLOUD_PROJECT;
      delete process.env.GOOGLE_CLOUD_PROJECT_ID;
      mockFreshOAuthCreds();

      const fetchMock = vi.fn(async (url: string) => {
        if (url.endsWith(":loadCodeAssist")) {
          return jsonResponse(200, {
            allowedTiers: [{ id: "standard-tier", isDefault: true }],
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getGeminiProjectId } = await import("../../src/providers/gemini.js");
      await expect(getGeminiProjectId()).rejects.toThrow(/GOOGLE_CLOUD_PROJECT|project/i);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("sends required Code Assist headers for discovery", async () => {
      process.env.GOOGLE_CLOUD_PROJECT = "env-project";
      mockFreshOAuthCreds("access_header_check");

      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith(":loadCodeAssist")) {
          const headers = init?.headers as Record<string, string>;
          expect(headers.Authorization).toBe("Bearer access_header_check");
          expect(headers["User-Agent"]).toBe("google-api-nodejs-client/9.15.1");
          expect(headers["X-Goog-Api-Client"]).toBe("gl-node/22.17.0");
          expect(headers["Client-Metadata"]).toBe(
            "ideType=IDE_UNSPECIFIED,platform=PLATFORM_UNSPECIFIED,pluginType=GEMINI"
          );

          return jsonResponse(200, {
            currentTier: { id: "standard-tier" },
            cloudaicompanionProject: "project-id",
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getGeminiProjectId } = await import("../../src/providers/gemini.js");
      await expect(getGeminiProjectId()).resolves.toBe("project-id");
    });

    it("polls onboarding operation every 5000ms", async () => {
      vi.useFakeTimers();
      mockFreshOAuthCreds();

      let pollCount = 0;
      const fetchMock = vi.fn(async (url: string) => {
        if (url.endsWith(":loadCodeAssist")) {
          return jsonResponse(200, {
            allowedTiers: [{ id: "free-tier", isDefault: true }],
          });
        }

        if (url.endsWith(":onboardUser")) {
          return jsonResponse(200, {
            done: false,
            name: "operations/test-op",
          });
        }

        if (url.includes("/v1internal/operations/test-op")) {
          pollCount += 1;
          return jsonResponse(200, {
            done: true,
            response: { cloudaicompanionProject: { id: "polled-project" } },
          });
        }

        throw new Error(`Unexpected fetch URL: ${url}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const timeoutSpy = vi.spyOn(global, "setTimeout");

      const { getGeminiProjectId } = await import("../../src/providers/gemini.js");
      const pending = getGeminiProjectId();
      await vi.advanceTimersByTimeAsync(5000);

      await expect(pending).resolves.toBe("polled-project");
      expect(pollCount).toBe(1);
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 5000);

      vi.useRealTimers();
    });
  });

  describe("getGeminiUrl", () => {
    it("returns Cloud Code Assist endpoint URL for streaming", async () => {
      const { getGeminiUrl } = await import("../../src/providers/gemini.js");
      const url = getGeminiUrl("gemini-2.5-flash-lite", true);

      expect(url).toBe(
        "https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse"
      );
    });

    it("returns Cloud Code Assist endpoint URL for non-streaming", async () => {
      const { getGeminiUrl } = await import("../../src/providers/gemini.js");
      const url = getGeminiUrl("gemini-2.5-flash-lite", false);

      expect(url).toBe(
        "https://cloudcode-pa.googleapis.com/v1internal:generateContent"
      );
    });
  });
});
