import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

// Google Cloud Code Assist API endpoint
// Uses OAuth authentication with Google Cloud credentials (cloud-platform scope)
export const GEMINI_API_BASE =
  "https://cloudcode-pa.googleapis.com";

export const GEMINI_CODE_ASSIST_HEADERS = {
  "User-Agent": "google-api-nodejs-client/9.15.1",
  "X-Goog-Api-Client": "gl-node/22.17.0",
  "Client-Metadata": "ideType=IDE_UNSPECIFIED,platform=PLATFORM_UNSPECIFIED,pluginType=GEMINI",
} as const;

const CODE_ASSIST_METADATA_BASE = {
  ideType: "IDE_UNSPECIFIED",
  platform: "PLATFORM_UNSPECIFIED",
  pluginType: "GEMINI",
} as const;

const FREE_TIER_ID = "free-tier";
const LEGACY_TIER_ID = "legacy-tier";
const ONBOARD_POLL_INTERVAL_MS = 5000;
const ONBOARD_MAX_POLL_ATTEMPTS = 20;

// ─── Credential shapes ─────────────────────────────────────────────────────

// Gemini CLI (google/gemini-cli) writes its OAuth state here
// Format: { access_token, refresh_token, expiry_date (ms timestamp), ... }
const CREDS_PATH = join(homedir(), ".gemini", "oauth_creds.json");

interface GeminiCLICreds {
  access_token: string;
  refresh_token?: string; // present but not usable without client_id/client_secret
  id_token?: string;
  scope: string;
  token_type: string;
  expiry_date: number; // milliseconds since epoch
}

interface GeminiDiscoveryError extends Error {
  status?: number;
  phase?: "discovery";
  retryAfterMs?: number;
}

interface GeminiUserTier {
  id?: string;
  isDefault?: boolean;
}

interface LoadCodeAssistResponse {
  currentTier?: GeminiUserTier | null;
  paidTier?: GeminiUserTier | null;
  allowedTiers?: GeminiUserTier[] | null;
  ineligibleTiers?: Array<{ reasonMessage?: string }> | null;
  cloudaicompanionProject?: string | { id?: string } | null;
}

interface OnboardUserResponse {
  name?: string;
  done?: boolean;
  response?: {
    cloudaicompanionProject?: {
      id?: string;
    };
  };
}

interface ProjectCache {
  projectId: string;
  userTier?: string;
}

// ─── In-process token + project caches ─────────────────────────────────────

interface TokenCache {
  accessToken: string;
  expiresAt: Date;
}

let tokenCache: TokenCache | null = null;
let projectCache: ProjectCache | null = null;
let pendingProjectDiscovery: Promise<string> | null = null;

// ─── Credential loading ────────────────────────────────────────────────────

function loadCreds(): GeminiCLICreds {
  try {
    return JSON.parse(readFileSync(CREDS_PATH, "utf-8")) as GeminiCLICreds;
  } catch {
    throw new Error(
      "No Gemini CLI auth found.\n" +
      "  Install: npm install -g @google/gemini-cli\n" +
      "  Authenticate: Run 'gemini' then type '/auth login'"
    );
  }
}

// ─── Token retrieval ───────────────────────────────────────────────────────
// NOTE: gemini-cli doesn't expose client_id/client_secret, so we can't refresh
// tokens ourselves. We use the access_token from the file and tell users to
// re-login when it expires.

export async function getGeminiToken(): Promise<string> {
  // Return in-process cached token if >60 s remains
  if (tokenCache && tokenCache.expiresAt > new Date(Date.now() + 60_000)) {
    return tokenCache.accessToken;
  }

  const creds = loadCreds();

  // Check if the token is still fresh
  const expiresAt = new Date(creds.expiry_date);
  if (expiresAt <= new Date(Date.now() + 60_000)) {
    throw new Error(
      "Gemini access token has expired.\n" +
      "  Re-authenticate: Run 'gemini' then type '/auth login'"
    );
  }

  // Cache and return the token
  tokenCache = { accessToken: creds.access_token, expiresAt };
  return creds.access_token;
}

// ─── Auth header helper ────────────────────────────────────────────────────
// Returns Authorization: Bearer <access_token> header for OAuth

export async function getGeminiAuthHeaders(): Promise<Record<string, string>> {
  const token = await getGeminiToken();
  return { Authorization: `Bearer ${token}` };
}

function createDiscoveryError(
  message: string,
  status: number,
  retryAfterMs?: number,
): GeminiDiscoveryError {
  const error = new Error(message) as GeminiDiscoveryError;
  error.status = status;
  error.phase = "discovery";
  if (retryAfterMs !== undefined) {
    error.retryAfterMs = retryAfterMs;
  }
  return error;
}

function parseRetryAfterMs(headers: Headers): number | undefined {
  const retryAfterMsHeader = headers.get("retry-after-ms");
  if (retryAfterMsHeader) {
    const parsed = Number(retryAfterMsHeader);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  const retryAfter = headers.get("retry-after");
  if (!retryAfter) return undefined;

  const asNumber = Number(retryAfter);
  if (Number.isFinite(asNumber) && asNumber > 0) {
    return Math.round(asNumber * 1000);
  }

  const asDate = Date.parse(retryAfter);
  if (!Number.isNaN(asDate)) {
    const delay = asDate - Date.now();
    return delay > 0 ? delay : undefined;
  }

  return undefined;
}

function normalizeProjectId(value: unknown): string | undefined {
  if (!value) return undefined;

  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  if (typeof value === "object") {
    const maybeId = (value as { id?: unknown }).id;
    if (typeof maybeId === "string") {
      const trimmed = maybeId.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
  }

  return undefined;
}

function buildProjectRequiredMessage(ineligibleReason?: string): string {
  if (ineligibleReason) {
    return ineligibleReason;
  }

  return (
    "Google Cloud project ID required but not found.\n" +
    "  Set GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID and ensure Gemini Code Assist is enabled"
  );
}

function buildIneligibleReasonMessage(
  ineligibleTiers: LoadCodeAssistResponse["ineligibleTiers"],
): string | undefined {
  const reasons = (ineligibleTiers ?? [])
    .map((tier) => tier.reasonMessage?.trim())
    .filter((message): message is string => Boolean(message));

  if (reasons.length === 0) {
    return undefined;
  }

  return reasons.join(", ");
}

function getOnboardTier(allowedTiers?: GeminiUserTier[] | null): GeminiUserTier {
  for (const tier of allowedTiers ?? []) {
    if (tier?.isDefault) {
      return tier;
    }
  }

  return {
    id: LEGACY_TIER_ID,
  };
}

function buildMetadata(
  projectId?: string,
  includeDuetProject = true,
): Record<string, string> {
  const metadata: Record<string, string> = {
    ideType: CODE_ASSIST_METADATA_BASE.ideType,
    platform: CODE_ASSIST_METADATA_BASE.platform,
    pluginType: CODE_ASSIST_METADATA_BASE.pluginType,
  };

  if (includeDuetProject && projectId) {
    metadata.duetProject = projectId;
  }

  return metadata;
}

async function parseJsonResponse<T>(response: Response): Promise<T | undefined> {
  const text = await response.text();
  if (!text) return undefined;

  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function throwForHttpFailure(
  response: Response,
  bodyMessage: string,
  context: string,
): never {
  const status = response.status;

  if (status === 401 || status === 403) {
    throw createDiscoveryError(`${context} authorization failed`, 401);
  }

  if (status === 429) {
    throw createDiscoveryError(
      `${context} rate limited${bodyMessage ? `: ${bodyMessage}` : ""}`,
      429,
      parseRetryAfterMs(response.headers),
    );
  }

  if (status >= 500) {
    throw createDiscoveryError(
      `${context} unavailable${bodyMessage ? `: ${bodyMessage}` : ""}`,
      status,
    );
  }

  throw createDiscoveryError(
    `${context} failed${bodyMessage ? `: ${bodyMessage}` : ""}`,
    status >= 400 ? status : 400,
  );
}

function getTierId(loadRes: LoadCodeAssistResponse, fallbackTierId: string): string {
  return loadRes.paidTier?.id ?? loadRes.currentTier?.id ?? fallbackTierId;
}

async function discoverGeminiProjectId(): Promise<string> {
  const envProjectId =
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT_ID ||
    undefined;

  let token: string;
  try {
    token = await getGeminiToken();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Auth failed";
    throw createDiscoveryError(message, 401);
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    ...GEMINI_CODE_ASSIST_HEADERS,
  };

  const loadResponse = await fetch(`${GEMINI_API_BASE}/v1internal:loadCodeAssist`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      cloudaicompanionProject: envProjectId,
      metadata: buildMetadata(envProjectId, true),
    }),
  });

  const loadData = await parseJsonResponse<LoadCodeAssistResponse>(loadResponse);

  if (!loadResponse.ok) {
    throwForHttpFailure(
      loadResponse,
      JSON.stringify(loadData ?? ""),
      "loadCodeAssist",
    );
  }

  if (loadData?.currentTier) {
    const projectId =
      normalizeProjectId(loadData.cloudaicompanionProject) || envProjectId;

    if (!projectId) {
      const reason = buildIneligibleReasonMessage(loadData.ineligibleTiers);
      throw createDiscoveryError(buildProjectRequiredMessage(reason), 400);
    }

    projectCache = {
      projectId,
      userTier: getTierId(loadData, loadData.currentTier.id ?? FREE_TIER_ID),
    };

    return projectId;
  }

  const onboardTier = getOnboardTier(loadData?.allowedTiers);
  const onboardTierId = onboardTier.id ?? LEGACY_TIER_ID;
  const isFreeTier = onboardTierId === FREE_TIER_ID;

  if (!isFreeTier && !envProjectId) {
    throw createDiscoveryError(buildProjectRequiredMessage(), 400);
  }

  const onboardRequest: Record<string, unknown> = {
    tierId: onboardTierId,
    metadata: buildMetadata(envProjectId, !isFreeTier),
  };

  if (!isFreeTier) {
    onboardRequest.cloudaicompanionProject = envProjectId;
  }

  const onboardResponse = await fetch(`${GEMINI_API_BASE}/v1internal:onboardUser`, {
    method: "POST",
    headers,
    body: JSON.stringify(onboardRequest),
  });

  const onboardLro = await parseJsonResponse<OnboardUserResponse>(onboardResponse);
  if (!onboardResponse.ok) {
    throwForHttpFailure(
      onboardResponse,
      JSON.stringify(onboardLro ?? ""),
      "onboardUser",
    );
  }

  if (!onboardLro) {
    throw createDiscoveryError("onboardUser returned empty response", 503);
  }
  let lro: OnboardUserResponse = onboardLro;

  if (!lro.done && lro.name) {
    for (let attempt = 0; attempt < ONBOARD_MAX_POLL_ATTEMPTS && !lro.done; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, ONBOARD_POLL_INTERVAL_MS));
      const operationName = lro.name;
      if (!operationName) break;

      const operationResponse: Response = await fetch(`${GEMINI_API_BASE}/v1internal/${operationName}`, {
        method: "GET",
        headers,
      });

      const polled: OnboardUserResponse | undefined =
        await parseJsonResponse<OnboardUserResponse>(operationResponse);
      if (!operationResponse.ok) {
        throwForHttpFailure(
          operationResponse,
          JSON.stringify(polled ?? ""),
          "onboardUser operation polling",
        );
      }

      if (!polled) {
        throw createDiscoveryError("onboardUser operation returned empty response", 503);
      }

      lro = polled;
    }
  }

  if (!lro.done) {
    throw createDiscoveryError("onboardUser operation timed out", 503);
  }

  const resolvedProjectId =
    normalizeProjectId(lro.response?.cloudaicompanionProject?.id) || envProjectId;

  if (!resolvedProjectId) {
    const reason = buildIneligibleReasonMessage(loadData?.ineligibleTiers);
    throw createDiscoveryError(buildProjectRequiredMessage(reason), 400);
  }

  projectCache = {
    projectId: resolvedProjectId,
    userTier: onboardTierId,
  };

  return resolvedProjectId;
}

export async function getGeminiProjectId(): Promise<string> {
  if (projectCache?.projectId) {
    return projectCache.projectId;
  }

  if (pendingProjectDiscovery) {
    return pendingProjectDiscovery;
  }

  pendingProjectDiscovery = discoverGeminiProjectId().finally(() => {
    pendingProjectDiscovery = null;
  });

  return pendingProjectDiscovery;
}

// ─── URL builder ─────────────────────────────────────────────────────────────
// Cloud Code Assist uses v1internal endpoint with SSE for streaming

export function getGeminiUrl(model: string, streaming: boolean): string {
  if (streaming) {
    return `${GEMINI_API_BASE}/v1internal:streamGenerateContent?alt=sse`;
  }
  return `${GEMINI_API_BASE}/v1internal:generateContent`;
}
