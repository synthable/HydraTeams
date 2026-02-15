# HydraTeams Testing Plan

## Overview
This document outlines the testing strategy for the **HydraTeams** project. Our goal is to ensure the reliability, accuracy, and maintainability of the translation proxy that serves as a bridge between Claude Code Agent Teams and various LLM providers (Gemini, OpenAI, etc.).

## 1. Current State & Strategy

The project currently relies on a robust **Unit Testing** strategy executed via **Vitest**.

### Core Principles
*   **Speed & Determinism:** Tests must run quickly and without flakiness.
*   **Isolation:** logic is tested in isolation using dependency injection or module mocking.
*   **No External Network Calls:** All external HTTP requests (to LLM providers) are mocked.
*   **Environment Safety:** Environment variables are snapshotted and restored between tests to prevent pollution.

### Tooling
*   **Runner:** [Vitest](https://vitest.dev/)
*   **Assertions:** Standard Vitest expectations (`expect`, `vi.fn`, etc.).
*   **Coverage:** `@vitest/coverage-v8`
*   **Mocking:** `vi.mock` for modules, `vi.doMock` for file system interactions (`node:fs`), and a global `fetch` mock for HTTP.

### Directory Structure
Tests are located in `test/` and mirror the `src/` structure:
*   `test/providers/`: Auth logic, URL generation, and token management.
*   `test/translators/`: Protocol translation (request/response mapping), token limiting, and tool definition mapping.
*   `test/mocks/`: Reusable system mocks (Environment, HTTP).
*   `test/fixtures/`: Factories for creating complex typed objects (e.g., Anthropic requests).

## 2. Test Levels

### Level 1: Unit Tests (Current)
**Focus:** Individual functions and modules.
**Coverage:**
*   **Translators:** Verifying that Anthropic requests are correctly converted to provider-specific formats (Gemini, OpenAI) and vice-versa.
    *   *Critical:* Token clamping, tool definitions, `tool_choice` mapping.
*   **Providers:** Verifying authentication flows (OAuth file reading, token refresh logic) and endpoint construction.
*   **Config:** Verifying configuration loading and validation.

**Command:**
```bash
npm test
```

### Level 2: Integration Tests (Planned)
**Focus:** The interaction between modules and the full request lifecycle through the proxy server.
**Goal:** Ensure that the `index.ts` entry point, `proxy.ts`, `translators`, and `providers` are wired together correctly.

**Strategy:**
1.  **Server Instantiation:** Spin up the actual `HydraTeams` HTTP server in a test harness.
2.  **Mocked Upstream:** Point the server to a local mock server or intercept outgoing requests to LLM providers.
3.  **Request Flow:** Send a real HTTP request to the proxy (mimicking Claude Code) and verify:
    *   The proxy accepts the request.
    *   The request is translated correctly before "sending" to the provider.
    *   The "provider's" response is translated back correctly.
    *   Streaming (SSE) is handled correctly end-to-end.

**Tools:** `supertest` or native `node:http` clients within Vitest.

### Level 3: Contract Tests (Planned)
**Focus:** Validating that our mocks match reality.
**Goal:** Prevent "mock drift" where tests pass but the code fails because the LLM provider API has changed or behaves differently than our mocks.

**Strategy:**
1.  **Record/Replay:** Create a separate suite that optionally runs against *real* LLM APIs to record responses.
2.  **Schema Validation:** Compare our `fixtures` and `mocks` against these recorded real-world responses or official OpenAPI specs.
3.  **Frequency:** Run on a schedule (e.g., nightly) rather than on every commit, as these require API keys and network access.

## 3. Continuous Integration (CI)

We need to establish a CI pipeline to enforce quality standards.

**Workflow Recommendations (`.github/workflows/test.yml`):**
1.  **Triggers:** Push to `main`, Pull Requests.
2.  **Steps:**
    *   Checkout code.
    *   Install dependencies (`npm ci`).
    *   Linting check (`npm run lint` - *to be added*).
    *   Type checking (`npm run build` or `tsc --noEmit`).
    *   Run Tests (`npm test`).
    *   Coverage Report (fail if coverage drops below threshold).

## 4. Implementation Plan

### Phase 1: Strengthen Unit Tests (Immediate)
*   Ensure all new translators (e.g., specific Gemini 2.0 features) have dedicated test cases.
*   Refine `test/fixtures` to ensure they strictly match Anthropic's latest SDK types.

### Phase 2: Add Integration Suite (Short-term)
1.  Refactor `src/index.ts` to export the server app creation logic (separating "listening" from "app definition") to allow testing without binding ports.
2.  Create `test/integration/proxy.test.ts`.
3.  Implement a test that simulates a full `messages` API call through the local server.

### Phase 3: Contract Testing & CI (Medium-term)
1.  Set up GitHub Actions.
2.  Create a "Contract" test suite that hits the real Gemini/OpenAI APIs (gated by a `LIVE_TESTS=true` env var).
3.  Use these real responses to update `test/mocks/http.ts`.

## 5. Conventions & Guidelines

*   **Naming:** `*.test.ts` for all test files.
*   **Description:** Use `describe('module')` -> `describe('function')` -> `it('behavior')`.
*   **AAA Pattern:** Arrange (setup mocks/inputs), Act (call function), Assert (expect results).
*   **Mocking:**
    *   Prefer `vi.spyOn` when possible.
    *   Use `vi.mock` for node modules.
    *   Always `vi.resetModules()` if modifying module-level state.
*   **Snapshots:** Use sparingly. Prefer explicit assertions for critical data structures to verify *why* values are correct, not just that they haven't changed.
