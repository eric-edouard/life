import { describe, expect, test } from "bun:test";

import type { StaticGateJob, StaticGateRun } from "./static-gate";
import {
  checkStaticCheckForMerge,
  isShaStaticRedOf,
  needsStaticGate,
  staticRunVerdictOf,
} from "./static-gate";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const OLD_BASE = "c".repeat(40);

const run = (overrides: Partial<StaticGateRun> = {}): StaticGateRun => ({
  display_title: "Life CI [scoped-branch]",
  event: "workflow_dispatch",
  head_sha: HEAD,
  id: 101,
  path: ".github/workflows/portable.yml",
  status: "completed",
  ...overrides,
});

const job = (
  name: string,
  conclusion: string | null = "success",
  steps?: StaticGateJob["steps"]
): StaticGateJob => ({
  conclusion,
  name,
  status: "completed",
  steps,
});

describe("needsStaticGate", () => {
  test("exempts direct-only docs/markdown while gating strict/release/code and empty file lists", () => {
    expect(needsStaticGate(["docs/workflow.md", "README.md"])).toBe(false);
    expect(needsStaticGate([])).toBe(true);
    expect(needsStaticGate(["prompts/main-session.md"])).toBe(true);
    expect(needsStaticGate(["scripts/doors/static-gate.ts"])).toBe(true);
    expect(needsStaticGate(["docs/workflow.md", "apps/server/src/x.ts"])).toBe(
      true
    );
  });
});

describe("staticRunVerdictOf", () => {
  test("accepts green Static checks (Linux) on Life CI [scoped-branch] and rejects filtered runs", () => {
    expect(
      staticRunVerdictOf(
        [run()],
        () => [job("Static checks (Linux)", "success")],
        HEAD
      )
    ).toEqual({ isBaseRed: false, isGreen: true });

    expect(
      staticRunVerdictOf(
        [run({ display_title: "Life CI [filtered: foo.test.ts]" })],
        () => [job("Static checks (Linux)", "success")],
        HEAD
      )
    ).toEqual({ isBaseRed: false, isGreen: false });
  });

  test("detects Base / Static checks (Linux) failure via job conclusion or continue-on-error step failure", () => {
    expect(
      staticRunVerdictOf(
        [run()],
        () => [
          job("Static checks (Linux)", "failure"),
          job("Base / Static checks (Linux)", "failure"),
        ],
        HEAD
      )
    ).toEqual({ isBaseRed: true, isGreen: false });

    expect(
      staticRunVerdictOf(
        [run()],
        () => [
          job("Static checks (Linux)", "failure"),
          job("Base / Static checks (Linux)", "success", [
            { conclusion: "failure", name: "Run synthetic checks" },
          ]),
        ],
        HEAD
      )
    ).toEqual({ isBaseRed: true, isGreen: false });
  });
});

describe("isShaStaticRedOf", () => {
  test("detects failed Static checks (Linux) on baseOid", () => {
    expect(
      isShaStaticRedOf(
        [
          run({
            display_title: "Promote v0.21.4 · 12 changes",
            head_sha: BASE,
          }),
        ],
        () => [job("Static checks (Linux)", "failure")],
        BASE
      )
    ).toBe(true);
    expect(
      isShaStaticRedOf(
        [run({ head_sha: BASE })],
        () => [job("Static checks (Linux)", "success")],
        BASE
      )
    ).toBe(false);
    // A later green run on the same baseOid clears an earlier transient failure.
    expect(
      isShaStaticRedOf(
        [run({ head_sha: BASE, id: 101 }), run({ head_sha: BASE, id: 102 })],
        (id) => [
          job("Static checks (Linux)", id === 101 ? "failure" : "success"),
        ],
        BASE
      )
    ).toBe(false);
  });
});

describe("checkStaticCheckForMerge", () => {
  test("passes direct-only PRs without querying GitHub", () => {
    let called = false;
    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "",
        files: ["docs/workflow.md"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => {
          called = true;
          return false;
        },
        mergeBaseOid: BASE,
        readVerdictForHead: () => {
          called = true;
          return undefined;
        },
      })
    ).toEqual([]);
    expect(called).toBe(false);
  });

  test("blocks missing/failing static checks and fail-closes when GitHub is unreadable", () => {
    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: BASE,
        readVerdictForHead: () => ({ isBaseRed: false, isGreen: false }),
      })[0]
    ).toContain('Main requires passing "Static checks (Linux)"');

    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: BASE,
        readVerdictForHead: () => undefined,
      })[0]
    ).toContain("Could not verify");
  });

  test("allows Static-check-inherited only when current baseOid is proven red and ignores stale or fenced bypasses", () => {
    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "Static-check-inherited: fixing 1 of 2 inherited main lint errors",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: BASE,
        readVerdictForHead: () => ({ isBaseRed: true, isGreen: false }),
      })
    ).toEqual([]);

    // Stale Base / Static checks failure from OLD_BASE must NOT bypass a green current BASE.
    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "Static-check-inherited: main was red when I branched",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: OLD_BASE,
        readVerdictForHead: () => ({ isBaseRed: true, isGreen: false }),
      })[0]
    ).toContain("Static-check-inherited refused");

    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "Static-check-inherited: fixing inherited main error",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => true,
        mergeBaseOid: OLD_BASE,
        readVerdictForHead: () => ({ isBaseRed: false, isGreen: false }),
      })
    ).toEqual([]);

    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "Static-check-inherited: trying to bypass green main",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => false,
        mergeBaseOid: BASE,
        readVerdictForHead: () => ({ isBaseRed: false, isGreen: false }),
      })[0]
    ).toContain("Static-check-inherited refused");

    expect(
      checkStaticCheckForMerge({
        baseOid: BASE,
        body: "```\nStatic-check-inherited: fenced example\n```",
        files: ["apps/server/src/x.ts"],
        headRefOid: HEAD,
        isBaseShaStaticRed: () => true,
        mergeBaseOid: BASE,
        readVerdictForHead: () => ({ isBaseRed: true, isGreen: false }),
      })[0]
    ).toContain('Main requires passing "Static checks (Linux)"');
  });
});
