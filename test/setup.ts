import { afterEach, beforeEach, vi } from "vitest";
import { restoreEnv, snapshotEnv } from "./mocks/env.js";

let envSnapshot = snapshotEnv();

beforeEach(() => {
  envSnapshot = snapshotEnv();
});

afterEach(() => {
  restoreEnv(envSnapshot);
  vi.restoreAllMocks();
  vi.resetModules();
});
