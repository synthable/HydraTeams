# HydraTeams TDD Workflow (Experimental)

> **⚠️ EXPERIMENTAL: NOT CURRENTLY IMPLEMENTED**
> This document outlines a proposed **Test-Driven Development (TDD)** strategy for the **HydraTeams** project. This workflow is currently a draft and has not yet been adopted by the team.

## Overview
This strategy prioritizes writing tests *before* implementation to drive design, ensure correctness, and enable safe refactoring.

## 1. TDD Workflow (The Core Loop)

All development follows the **Red-Green-Refactor** cycle:

### 🔴 Step 1: Red (Write a Failing Test)
1.  **Understand the Requirement:** Define exactly what the new feature or fix should do.
2.  **Create/Open Test File:** Locate the corresponding `*.test.ts` or create a new one in `test/`.
3.  **Write the Test:** Define the expected behavior (inputs -> outputs) using `it()` and `expect()`.
    *   *Tip:* This forces you to design the API/Function signature before writing it.
4.  **Run Test:** Execute `npm test`. **Verify it fails** (compilation error or assertion failure). This confirms the test is testing what you think it is.

### 🟢 Step 2: Green (Make it Pass)
1.  **Implement Logic:** Write the *minimal* amount of code in `src/` to satisfy the test.
2.  **Ignore Best Practices (Temporarily):** It is okay to hardcode values or duplicate logic just to get the test to pass.
3.  **Run Test:** Execute `npm test`. **Verify it passes.**

### 🔵 Step 3: Refactor (Clean Up)
1.  **Improve Code:** Remove duplication, rename variables, extract functions, or optimize performance.
2.  **Improve Tests:** Ensure tests are readable and cover edge cases.
3.  **Verify Safety:** Run `npm test` continuously to ensure no regressions.

---

## 2. Testing Levels & TDD Approach

### Level 1: Unit Tests (The TDD Workhorse)
**Focus:** Individual functions (Translators, Providers).
**TDD Approach:**
*   **New Feature:** Start by writing a test case for the "happy path" (e.g., "should translate basic message"). Then add edge cases (e.g., "should clamp tokens").
*   **Bug Fix:** **STOP.** Do not fix the bug yet. Write a test case that reproduces the bug (fails). *Then* fix it.

**Tooling:**
*   Use **Watch Mode** for instant feedback:
    ```bash
    npm run test -- --watch
    ```

### Level 2: Integration Tests (TDD for Wiring)
**Focus:** Request lifecycle (Server -> Proxy -> Translator -> Provider).
**TDD Approach:**
1.  Write a test using `supertest` that sends a request to the proxy.
2.  Assert that the response is `500` or `404` (because the route/logic doesn't exist).
3.  Implement the route handling in `src/index.ts` or `src/proxy.ts`.
4.  Assert the response is `200 OK` and contains expected data.

### Level 3: Contract Tests (Verification)
**Focus:** External API alignment.
**Approach:**
*   These are harder to TDD strictly since we don't control the external API.
*   **Strategy:** Write these *after* a feature is stable to "lock in" the behavior, or use them to explore a new API before implementing the provider logic ("Spike Testing").

---

## 3. Tooling & Configuration

*   **Runner:** [Vitest](https://vitest.dev/)
*   **Command:** `npm test` (runs `vitest`)
*   **Watch Mode:** `npm run dev` or `vitest` (default).
*   **Mocking:**
    *   **TDD Rule:** Mock external dependencies (Filesystem, Network) *immediately* in the test setup. Don't let a test fail because of a missing file; let it fail because your logic is missing.

## 4. Directory Structure (Mirroring)
Keep tests close to the code they verify.

```text
src/
├── translators/
│   └── request.ts
test/
├── translators/
│   └── request.test.ts  <-- Edit this FIRST
```

## 5. Implementation Roadmap (TDD Style)

### Phase 1: Establish the TDD Loop (Immediate)
*   **Action:** When picking up the next task, **do not touch `src/`** until you have a red terminal in `test/`.
*   **Goal:** 100% of new code is covered by tests at the moment of creation.

### Phase 2: Refactor for Testability (Short-term)
*   **Problem:** Some code might be hard to test (tight coupling).
*   **TDD Fix:**
    1.  Write a high-level integration test that covers the current behavior (Green).
    2.  Refactor the code to be more modular (dependency injection).
    3.  Write granular unit tests for the new modules (Red-Green-Refactor).

### Phase 3: CI Enforcement (Medium-term)
*   **Action:** Configure CI to block PRs if coverage drops.
*   **Rationale:** In TDD, high coverage is a side effect, not a target. If coverage drops, it means someone skipped the "Red" step.

## 6. Conventions

*   **Files:** `*.test.ts`
*   **Naming:** `it('should [expected behavior] when [context]')`
*   **Structure:**
    ```typescript
    describe('calcTokenUsage', () => {
      it('should return 0 for empty string', () => {
        // Arrange
        const input = "";
        // Act
        const result = calcTokenUsage(input); // <--- Function might not exist yet!
        // Assert
        expect(result).toBe(0);
      });
    });
    ```
