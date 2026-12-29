import { join } from "node:path";

// The phone flows' build and results, one folder per checkout: a worktree never tests another's binary or wipes its run.
// Inside `.build/dd`, which shared build Macs keep between jobs: in /tmp it was cleaned away and every run built from nothing.
// Its own folder there, so another build never swaps the app under the `built` stamp.
// CI may pass LIFE_E2E_DERIVED_DATA to reuse portable.yml's pre-warmed .build/DerivedData cache.
const customDerived = process.env.LIFE_E2E_DERIVED_DATA?.trim();
export const DERIVED =
  customDerived !== undefined && customDerived !== ""
    ? customDerived
    : join(import.meta.dir, "../..", ".build/dd/e2e");
export const RESULT = join(DERIVED, "result.xcresult");
