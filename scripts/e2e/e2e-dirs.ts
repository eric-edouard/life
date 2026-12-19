import { join } from "node:path";

import { digest } from "@life/server/src/core/hash";

// The phone flows' build and results, one folder per checkout: a worktree never tests another's binary or wipes its run.
const REPO = join(import.meta.dir, "../..");
export const E2E_DIR = `/tmp/voice-e2e-${digest("sha256", REPO, 8)}`;
export const DERIVED = join(E2E_DIR, "dd");
export const RESULT = join(DERIVED, "result.xcresult");
