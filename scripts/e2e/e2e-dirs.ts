import { join } from "node:path";

import { digest } from "@life/server/src/core/hash";

// The phone flows' build and results, one folder per checkout: a worktree never tests another's binary or wipes its run.
// CI may pass LIFE_E2E_DERIVED_DATA to reuse portable.yml's pre-warmed .build/DerivedData cache.
const REPO = join(import.meta.dir, "../..");
export const E2E_DIR = `/tmp/voice-e2e-${digest("sha256", REPO, 8)}`;
const customDerived = process.env.LIFE_E2E_DERIVED_DATA?.trim();
export const DERIVED =
  customDerived !== undefined && customDerived !== ""
    ? customDerived
    : join(E2E_DIR, "dd");
export const RESULT = join(DERIVED, "result.xcresult");
