import { describe, expect, test as it } from "bun:test";
import { join } from "node:path";

import { z } from "zod";

import { testWorkspace } from "../shared/test-workspace";
import {
  ALL_HOSTED_MATRIX,
  canReuseDispatchProof,
  isMacPackagedPlanned,
  isMacRunner,
  isPromotionDispatch,
  isScopedBranchDispatch,
  isWindowsCheckPlanned,
  MAC_BRANCH_SLOT_GROUPS,
  MAC_MAIN_SLOT_GROUP,
  MAC_PROMOTE_SLOT_GROUP,
  macConcurrencyGroupOf,
  planHostedMatrix,
  proofKeyPlanOf,
  proofKeysOf,
  scopeBaseOf,
} from "./hosted-plan";

const groupsOf = (entries: { group: string }[]): string[] =>
  entries.map((entry) => entry.group);
const allGroups = groupsOf([...ALL_HOSTED_MATRIX]);

describe("hosted CI push and dispatch planning", () => {
  it("refreshes only the Swift cache on push to main and runs all 4 groups on unfiltered dispatch", () => {
    expect(
      groupsOf(
        planHostedMatrix({
          changedFiles: ["apps/ios/Life/App.swift"],
          eventName: "push",
          skipGroups: ["application", "apple", "voice"],
        })
      )
    ).toStrictEqual(["apple"]);
    expect(
      groupsOf(
        planHostedMatrix({
          dispatchGroup: "all",
          eventName: "workflow_dispatch",
          skipGroups: ["application"],
        })
      )
    ).toStrictEqual(allGroups);
  });

  // 19 Dec 2026: a filtered `apple` dispatch ran no step and went green without building Swift.
  it("a filtered dispatch plans only the Bun groups, and refuses a group that can't run a filter", () => {
    const filter = "apps/voice-server/x.test.ts";
    expect(
      groupsOf(
        planHostedMatrix({
          dispatchGroup: "all",
          eventName: "workflow_dispatch",
          filter,
        })
      )
    ).toStrictEqual(["voice", "application"]);
    expect(() =>
      planHostedMatrix({
        dispatchGroup: "apple",
        eventName: "workflow_dispatch",
        filter,
      })
    ).toThrow("only in the application or voice group");
  });

  it("allocates only the requested group on filtered workflow_dispatch", () => {
    expect(
      planHostedMatrix({
        dispatchGroup: "voice",
        eventName: "workflow_dispatch",
      })
    ).toStrictEqual([
      {
        group: "voice",
        label: "Voice tests (Linux)",
        runner: "ubuntu-24.04",
      },
    ]);
    expect(() =>
      planHostedMatrix({
        dispatchGroup: "bogus",
        eventName: "workflow_dispatch",
      })
    ).toThrow("Unknown dispatch group");
  });
});

const runPlanCli = async (
  args: string[]
): Promise<{ code: number; output: string; stdout: string }> => {
  using dir = testWorkspace();
  const outPath = join(dir.path, "github-output");
  const proc = Bun.spawn(
    [
      "bun",
      "scripts/gates/hosted-plan.ts",
      ...args,
      "--github-output",
      outPath,
    ],
    { stderr: "pipe", stdout: "pipe" }
  );
  const [stdout, code] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  return { code, output: await Bun.file(outPath).text(), stdout };
};

describe("hosted CI dispatch proof reuse", () => {
  it("reuses proven digests on unfiltered non-promotion branch dispatches and keeps static", () => {
    const branch = "refs/heads/t3/feature";
    expect(
      groupsOf(
        planHostedMatrix({
          dispatchGroup: "all",
          eventName: "workflow_dispatch",
          filter: "",
          ref: branch,
          skipGroups: ["apple", "voice", "static"],
          title: "",
        })
      )
    ).toStrictEqual(["static", "application"]);
    expect(
      planHostedMatrix({
        dispatchGroup: "apple",
        eventName: "workflow_dispatch",
        filter: "",
        ref: branch,
        skipGroups: ["apple"],
        title: "",
      })
    ).toStrictEqual([]);
    expect(
      groupsOf(
        planHostedMatrix({
          dispatchGroup: "all",
          eventName: "workflow_dispatch",
          filter: "",
          ref: "refs/heads/main",
          skipGroups: ["apple"],
          title: "",
        })
      )
    ).toStrictEqual(["static", "voice", "application"]);
  });

  it("never skips groups for promotion, filtered, tag, or missing-ref dispatches", () => {
    const allSkip = ["voice", "application", "apple"];
    const fullCases = [
      {
        ref: "refs/heads/t3/feature",
        title: "Promote v0.10.1 · 26 changes",
      },
      { ref: "refs/heads/t3/feature", title: " " },
      { ref: "refs/heads/promote/v0.10.1", title: "" },
      { ref: "promote/fc85b69b878b", title: "" },
      {
        filter: "scripts/gates/hosted-plan.test.ts",
        ref: "refs/heads/t3/feature",
        title: "",
      },
      { ref: "refs/tags/v0.10.0", title: "" },
      { ref: "", title: "" },
      { ref: undefined, title: "" },
    ];
    for (const input of fullCases) {
      expect(canReuseDispatchProof(input)).toBe(false);
      expect(
        groupsOf(
          planHostedMatrix({
            dispatchGroup: "all",
            eventName: "workflow_dispatch",
            skipGroups: allSkip,
            ...input,
          })
        )
      ).toStrictEqual(
        // A filter runs only in the Bun groups, never skipped.
        input.filter !== undefined && input.filter !== ""
          ? ["voice", "application"]
          : allGroups
      );
    }
    expect(isPromotionDispatch("refs/heads/promote/v0.10.1", "")).toBe(true);
    expect(
      isPromotionDispatch("refs/heads/t3/feature", "Promote v0.10.1 · 1 change")
    ).toBe(true);
    expect(isPromotionDispatch("refs/heads/t3/feature", "")).toBe(false);
  });

  it("cli writes has_jobs=false on skipped branch dispatch and keeps promotion runs full", async () => {
    const skipped = await runPlanCli([
      "--event",
      "workflow_dispatch",
      "--group=apple",
      "--ref=refs/heads/t3/feature",
      "--title=",
      "--filter=",
      "--skip-groups=apple",
    ]);
    expect(skipped.code).toBe(0);
    expect(skipped.output.trim().split("\n")).toStrictEqual([
      "matrix=[]",
      "has_jobs=false",
      "windows=false",
      "mac_packaged=false",
      "mac_packaged_concurrency=mac-slot-branch-0",
    ]);
    expect(skipped.stdout).toContain("reused: apple");

    const promoted = await runPlanCli([
      "--event",
      "workflow_dispatch",
      "--group=apple",
      "--ref=refs/heads/t3/feature",
      "--title=--dash-title",
      "--filter=",
      "--skip-groups=apple",
    ]);
    expect(promoted.code).toBe(0);
    expect(promoted.output).toContain("has_jobs=true\n");
    expect(promoted.output).toContain('"group":"apple"');
    expect(promoted.stdout).not.toContain("reused:");
  });
});

describe("hosted CI pull request planning", () => {
  it("skips apple and voice on server-only PRs, and skips application on pure Swift UI PRs", () => {
    expect(
      groupsOf(
        planHostedMatrix({
          changedFiles: ["apps/server/src/memory/matters/store.ts"],
          eventName: "pull_request",
        })
      )
    ).toStrictEqual(["static", "application"]);
    expect(
      groupsOf(
        planHostedMatrix({
          changedFiles: ["apps/ios/Life/Views/Button.swift"],
          eventName: "pull_request",
        })
      )
    ).toStrictEqual(["static", "apple"]);
  });

  it("skips already-proven groups on mixed-PR follow-up commits while keeping static", () => {
    expect(
      groupsOf(
        planHostedMatrix({
          changedFiles: [
            "apps/server/src/memory/matters/store.ts",
            "apps/ios/Life/Views/Button.swift",
          ],
          eventName: "pull_request",
          skipGroups: ["application", "static"],
        })
      )
    ).toStrictEqual(["static", "apple"]);
  });
});

describe("hosted CI pull request wire and fallback rules", () => {
  it("includes voice on core/ and push-relay, and all groups on wire fixtures", () => {
    expect(
      groupsOf(
        planHostedMatrix({
          changedFiles: ["apps/server/src/core/clock.ts"],
          eventName: "pull_request",
        })
      )
    ).toStrictEqual(["static", "voice", "application"]);
    expect(
      groupsOf(
        planHostedMatrix({
          changedFiles: ["apps/push-relay/src/index.ts"],
          eventName: "pull_request",
        })
      )
    ).toStrictEqual(["static", "voice", "application"]);
    expect(
      groupsOf(
        planHostedMatrix({
          changedFiles: ["fixtures/wire-contract.json"],
          eventName: "pull_request",
        })
      )
    ).toStrictEqual(allGroups);
  });

  it("runs only static on prose PRs and falls back to all groups on global files or unknown diff", () => {
    expect(
      groupsOf(
        planHostedMatrix({
          changedFiles: ["plan/2026-12-16-ci-speed.md"],
          eventName: "pull_request",
        })
      )
    ).toStrictEqual(["static"]);
    expect(
      groupsOf(
        planHostedMatrix({
          changedFiles: ["package.json"],
          eventName: "pull_request",
        })
      )
    ).toStrictEqual(allGroups);
    expect(
      groupsOf(
        planHostedMatrix({
          eventName: "pull_request",
        })
      )
    ).toStrictEqual(allGroups);
  });
});

const digests = {
  apple: "apple",
  application: "app",
  static: "static",
  voice: "voice",
};
const ios = ["apps/ios/Life/Views/Button.swift"];
const pr = "pull_request";

describe("swift proof reuse across PR bases", () => {
  it("uses the same lookup and save key when only unrelated server code changed", async () => {
    const before = await proofKeysOf(digests, pr, "aaaa1111", ios);
    const changedFiles = [...ios, "apps/server/src/memory/store.ts"];
    const after = await proofKeysOf(digests, pr, "bbbb2222", changedFiles);
    expect(before.apple).toBeTruthy();
    expect(after.apple).toBe(before.apple);
    expect(after.application).not.toBe(before.application);
    expect(after.voice).not.toBe(before.voice);
    const input = { changedFiles, eventName: pr, proofKeys: after };
    expect(
      planHostedMatrix(input).find((row) => row.group === "apple")?.proofKey
    ).toBe(before.apple);
    expect(
      groupsOf(planHostedMatrix({ ...input, skipGroups: ["apple"] }))
    ).toStrictEqual(["static", "application"]);
  });

  it("rejects different inputs or steps, including a change from scoped to full checks", async () => {
    const base = "aaaa1111";
    const original = await proofKeysOf(digests, pr, base, ios);
    const changed = await proofKeysOf(
      { ...digests, apple: "new" },
      pr,
      base,
      ios
    );
    const mac = await proofKeysOf(digests, pr, base, ["apps/mac/App.swift"]);
    const global = await proofKeysOf(digests, pr, base, [
      ...ios,
      "package.json",
    ]);
    expect(changed.apple).not.toBe(original.apple);
    expect(mac.apple).not.toBe(original.apple);
    expect(global.apple).not.toBe(original.apple);
    expect(global.apple).not.toBe(
      (await proofKeysOf(digests, "push", "")).apple
    );
    expect(global.apple).toContain("-scoped-");
  });

  it("runs Apple gates again when their baseline comparison depends on the base", async () => {
    const keys = await proofKeysOf(digests, pr, "aaaa1111", [
      ...ios,
      "scripts/gates/swiftlint-baseline.json",
    ]);
    expect(keys.apple).toBeUndefined();
    expect(keys.voice).toBeTruthy();
  });

  it("does not offer proof keys for unknown PR inputs", async () => {
    expect(await proofKeysOf(undefined, pr, "aaaa1111", ios)).toStrictEqual({});
    expect(await proofKeysOf(digests, pr, "aaaa1111")).toStrictEqual({});
    expect(await proofKeysOf(digests, pr, "aaaa1111", [])).toStrictEqual({});
  });
});

describe("branch dispatch scoping and proof isolation", () => {
  const baseSha = "aaaa1111bbbb2222cccc3333dddd4444eeee5555";
  const featureRef = "refs/heads/t3/feature";

  it("scopes only unfiltered, untitled non-protected branch dispatches and preserves PR/unknown fail-closed rules", () => {
    expect(
      isScopedBranchDispatch({ filter: "", ref: featureRef, title: "" })
    ).toBe(true);
    expect(
      scopeBaseOf({
        base: baseSha,
        eventName: "workflow_dispatch",
        filter: "",
        ref: featureRef,
        title: "",
      })
    ).toBe(baseSha);
    // Retained PR predicate.
    expect(
      scopeBaseOf({
        base: baseSha,
        eventName: "pull_request",
        filter: "",
        ref: featureRef,
        title: "",
      })
    ).toBe(baseSha);
    expect(
      scopeBaseOf({
        base: "",
        eventName: "pull_request",
      })
    ).toBe("");

    const fullDispatches = [
      { base: "", eventName: "workflow_dispatch", ref: featureRef, title: "" },
      {
        base: baseSha,
        eventName: "workflow_dispatch",
        ref: "refs/heads/main",
        title: "",
      },
      {
        base: baseSha,
        eventName: "workflow_dispatch",
        ref: "refs/heads/production",
        title: "",
      },
      {
        base: baseSha,
        eventName: "workflow_dispatch",
        ref: "refs/heads/promote/v0.10.2",
        title: "",
      },
      {
        base: baseSha,
        eventName: "workflow_dispatch",
        ref: "promote/v0.10.2",
        title: "",
      },
      {
        base: baseSha,
        eventName: "workflow_dispatch",
        ref: featureRef,
        title: "Promote v0.10.2 · 3 changes",
      },
      {
        base: baseSha,
        eventName: "workflow_dispatch",
        ref: featureRef,
        title: " ",
      },
      {
        base: baseSha,
        eventName: "workflow_dispatch",
        filter: "scripts/gates/hosted-plan.test.ts",
        ref: featureRef,
        title: "",
      },
      {
        base: baseSha,
        eventName: "workflow_dispatch",
        ref: "refs/tags/v0.10.2",
        title: "",
      },
      { base: baseSha, eventName: "workflow_dispatch", ref: "", title: "" },
      {
        base: baseSha,
        eventName: "workflow_dispatch",
        ref: undefined,
        title: "",
      },
      { base: baseSha, eventName: "push", ref: "refs/heads/main", title: "" },
      { base: baseSha, eventName: "schedule", ref: featureRef, title: "" },
      {
        base: baseSha,
        eventName: "repository_dispatch",
        ref: featureRef,
        title: "",
      },
    ];
    for (const input of fullDispatches) {
      expect(scopeBaseOf(input)).toBe("");
    }
  });

  it("namespaces every scoped proof save away from full keys while offering read-only full fallback keys", async () => {
    const opts = { filter: "", ref: featureRef, title: "" };
    const fullPush = await proofKeyPlanOf(digests, "push", "");
    const macOnly = await proofKeyPlanOf(
      digests,
      "workflow_dispatch",
      baseSha,
      ["apps/mac/Sources/LifeApp/App.swift"],
      opts
    );
    const iosOnly = await proofKeyPlanOf(
      digests,
      "workflow_dispatch",
      baseSha,
      ios,
      opts
    );
    const voiceQuietOnly = await proofKeyPlanOf(
      digests,
      "workflow_dispatch",
      baseSha,
      ["apps/voice-quiet/Sources/QuietCore/Helper.swift"],
      opts
    );
    const mixedSwift = await proofKeyPlanOf(
      digests,
      "workflow_dispatch",
      baseSha,
      ["apps/mac/Sources/LifeApp/App.swift", ...ios],
      opts
    );
    const allTargets = await proofKeyPlanOf(
      digests,
      "workflow_dispatch",
      baseSha,
      ["package.json"],
      opts
    );
    const nonSwift = await proofKeyPlanOf(
      digests,
      "workflow_dispatch",
      baseSha,
      ["apps/server/src/memory/store.ts"],
      opts
    );
    const baselineEdit = await proofKeyPlanOf(
      digests,
      "workflow_dispatch",
      baseSha,
      ["scripts/gates/swiftlint-baseline.json"],
      opts
    );
    const emptyDiff = await proofKeyPlanOf(
      digests,
      "workflow_dispatch",
      baseSha,
      [],
      opts
    );

    // Every scoped save is strictly distinct from full keys — even when all 9 Apple steps run.
    for (const plan of [
      macOnly,
      iosOnly,
      voiceQuietOnly,
      mixedSwift,
      allTargets,
      nonSwift,
    ]) {
      expect(plan.save.apple).toContain("-scoped-");
      expect(plan.save.apple).not.toBe(fullPush.save.apple);
      expect(plan.full.apple).toBe(fullPush.save.apple);
      expect(plan.save.application).toContain("-scoped-aaaa1111");
      expect(plan.save.application).not.toBe(fullPush.save.application);
      expect(plan.full.application).toBe(fullPush.save.application);
      expect(plan.save.voice).toContain("-scoped-aaaa1111");
      expect(plan.save.voice).not.toBe(fullPush.save.voice);
      expect(plan.full.voice).toBe(fullPush.save.voice);
    }
    expect(macOnly.save.apple).not.toBe(iosOnly.save.apple);
    expect(voiceQuietOnly.save.apple).not.toBe(macOnly.save.apple);
    expect(mixedSwift.save.apple).not.toBe(macOnly.save.apple);
    expect(mixedSwift.save.apple).not.toBe(iosOnly.save.apple);
    expect(nonSwift.save.apple).not.toBe(macOnly.save.apple);

    // Baseline edits omit both save and full fallback keys for apple.
    expect(baselineEdit.save.apple).toBeUndefined();
    expect(baselineEdit.full.apple).toBeUndefined();

    // Empty diff falls back to full keys in both plan and check.
    expect(emptyDiff.save).toStrictEqual(fullPush.save);
    expect(emptyDiff.full).toStrictEqual({});

    // Matrix outcomes: scoped hit, full hit, and both miss (saving scoped key only).
    const hitMatrix = planHostedMatrix({
      dispatchGroup: "apple",
      eventName: "workflow_dispatch",
      filter: "",
      proofKeys: macOnly.save,
      ref: featureRef,
      skipGroups: ["apple"],
      title: "",
    });
    expect(hitMatrix).toStrictEqual([]);

    const missMatrix = planHostedMatrix({
      dispatchGroup: "apple",
      eventName: "workflow_dispatch",
      filter: "",
      proofKeys: macOnly.save,
      ref: featureRef,
      skipGroups: [],
      title: "",
    });
    expect(missMatrix).toHaveLength(1);
    expect(missMatrix[0]?.proofKey).toBe(macOnly.save.apple);
    expect(missMatrix[0]?.proofKey).not.toBe(fullPush.save.apple);
  });
});

describe("hosted macOS runner concurrency slot allocation", () => {
  it("partitions Mac runners into bounded groups while keeping Linux unbounded", () => {
    expect(isMacRunner("xcode-27")).toBe(true);
    expect(isMacRunner("macos-15")).toBe(true);
    expect(isMacRunner("ubuntu-24.04")).toBe(false);

    // Promote refs always get their dedicated slot, independent of runId.
    expect(
      macConcurrencyGroupOf({
        ref: "refs/heads/promote/v0.10.3",
        runId: "50111744443",
        runner: "xcode-27",
      })
    ).toBe(MAC_PROMOTE_SLOT_GROUP);
    expect(
      macConcurrencyGroupOf({
        ref: "promote/v0.10.3",
        runId: "50121256638",
        runner: "xcode-27",
      })
    ).toBe(MAC_PROMOTE_SLOT_GROUP);

    // main and production share the single main slot.
    expect(
      macConcurrencyGroupOf({
        ref: "refs/heads/main",
        runId: "50130772923",
        runner: "xcode-27",
      })
    ).toBe(MAC_MAIN_SLOT_GROUP);
    expect(
      macConcurrencyGroupOf({
        ref: "refs/heads/production",
        runId: "50130772924",
        runner: "xcode-27",
      })
    ).toBe(MAC_MAIN_SLOT_GROUP);

    // Feature branches shard across the two branch buckets by runId parity.
    expect(
      macConcurrencyGroupOf({
        ref: "refs/heads/t3/feature",
        runId: "50130772924",
        runner: "xcode-27",
      })
    ).toBe(MAC_BRANCH_SLOT_GROUPS[0]);
    expect(
      macConcurrencyGroupOf({
        ref: "refs/heads/t3/feature",
        runId: "50130772925",
        runner: "xcode-27",
      })
    ).toBe(MAC_BRANCH_SLOT_GROUPS[1]);

    // Unknown, empty, tag, or non-numeric runId fail closed into branch bucket 0.
    for (const ref of ["refs/tags/v0.10.0", "", undefined]) {
      expect(
        macConcurrencyGroupOf({
          ref,
          runId: "not-a-number",
          runner: "xcode-27",
        })
      ).toBe(MAC_BRANCH_SLOT_GROUPS[0]);
    }

    // Linux runners stay unbounded regardless of ref.
    for (const ref of [
      "refs/heads/promote/v0.10.3",
      "refs/heads/main",
      "refs/heads/t3/feature",
    ]) {
      expect(
        macConcurrencyGroupOf({
          ref,
          runId: "50130772925",
          runner: "ubuntu-24.04",
        })
      ).toBe("");
    }
  });

  it("propagates concurrencyGroup only on Mac rows in planned matrices and CLI output", async () => {
    const branchAll = planHostedMatrix({
      dispatchGroup: "all",
      eventName: "workflow_dispatch",
      ref: "refs/heads/t3/feature",
      runId: "101",
    });
    expect(
      branchAll.find((entry) => entry.group === "apple")?.concurrencyGroup
    ).toBe("mac-slot-branch-1");
    for (const group of ["static", "voice", "application"]) {
      expect(
        branchAll.find((entry) => entry.group === group)?.concurrencyGroup
      ).toBeUndefined();
    }

    const cli = await runPlanCli([
      "--event",
      "workflow_dispatch",
      "--group",
      "apple",
      "--ref",
      "refs/heads/promote/v0.10.3",
      "--run-id",
      "50131693607",
    ]);
    expect(cli.code).toBe(0);
    const matrixLine = cli.output
      .split("\n")
      .find((line) => line.startsWith("matrix="));
    expect(matrixLine).toBeDefined();
    const parsed = z
      .array(
        z.object({
          concurrencyGroup: z.string().optional(),
          group: z.string(),
        })
      )
      .parse(JSON.parse((matrixLine ?? "").slice("matrix=".length)));
    expect(parsed[0]?.concurrencyGroup).toBe(MAC_PROMOTE_SLOT_GROUP);
  });
});

describe("Windows install proof planning", () => {
  const dispatch = { eventName: "workflow_dispatch" };
  it.each([
    ["a promotion or full run (no diff)", { ...dispatch }, true],
    [
      "a branch run touching the Windows host",
      { ...dispatch, changedFiles: ["apps/server/src/host/windows/update.ts"] },
      true,
    ],
    [
      "a branch run touching the send guard",
      {
        ...dispatch,
        changedFiles: ["apps/server/src/agent-service/runtimes/send-guard.ts"],
      },
      true,
    ],
    ...[
      "apps/server/src/core/lock.ts",
      "apps/server/src/core/process-start.ts",
      "apps/server/src/host/http/mac-link.ts",
      "apps/server/src/host/connector/oauth-store.ts",
      "apps/server/src/host/status/app-answer.ts",
      "apps/server/src/models/providers/codex-package.ts",
      "apps/whatsapp-link/main.go",
      "scripts/e2e/windows-setup.ts",
      "scripts/e2e/windows-install.ps1",
      "scripts/packaging/check-windows-tray.ps1",
      "scripts/packaging/check-windows-speech.ts",
    ].map(
      (file) =>
        [
          `a branch run touching ${file}`,
          { ...dispatch, changedFiles: [file] },
          true,
        ] as const
    ),
    [
      "a branch run touching other host HTTP code",
      {
        ...dispatch,
        changedFiles: ["apps/server/src/host/http/status-reads.ts"],
      },
      false,
    ],
    [
      "a branch run touching Windows packaging",
      { ...dispatch, changedFiles: ["scripts/packaging/windows-t3.ts"] },
      true,
    ],
    [
      "a branch run touching another e2e script",
      { ...dispatch, changedFiles: ["scripts/e2e/simulator.ts"] },
      false,
    ],
    [
      "a branch run elsewhere",
      { ...dispatch, changedFiles: ["apps/ios/Life/App.swift", "docs/x.md"] },
      false,
    ],
    [
      "the windows group alone",
      { ...dispatch, dispatchGroup: "windows" },
      true,
    ],
    ["another group", { ...dispatch, dispatchGroup: "voice" }, false],
    [
      "a filtered run",
      { ...dispatch, filter: "scripts/packaging/windows-t3.test.ts" },
      false,
    ],
    ["a push to main", { eventName: "push" }, false],
  ] as const)("%s: %p", (_, input, planned) => {
    expect(isWindowsCheckPlanned(input)).toBe(planned);
  });
  it("plans no Linux or Mac group for the windows group alone", () => {
    expect(
      planHostedMatrix({
        dispatchGroup: "windows",
        eventName: "workflow_dispatch",
      })
    ).toStrictEqual([]);
  });
});

describe("hosted CI Mac packaged onboarding proof planning (M5)", () => {
  const dispatch = { eventName: "workflow_dispatch" } as const;
  it.each([
    [
      "promotion run on promote/* ref",
      {
        ...dispatch,
        changedFiles: ["docs/README.md"],
        ref: "refs/heads/promote/v0.15.0",
      },
      true,
    ],
    [
      "titled promotion run",
      {
        ...dispatch,
        changedFiles: ["docs/README.md"],
        title: "Promote v0.15.0",
      },
      true,
    ],
    [
      "explicit mac-e2e group",
      {
        ...dispatch,
        changedFiles: ["docs/README.md"],
        dispatchGroup: "mac-e2e",
      },
      true,
    ],
    [
      "full all dispatch (no diff)",
      { ...dispatch, dispatchGroup: "all" },
      true,
    ],
    [
      "scoped branch touching apps/mac",
      {
        ...dispatch,
        changedFiles: ["apps/mac/Sources/LifeApp/SetupView.swift"],
      },
      true,
    ],
    [
      "scoped branch touching release DMG gate",
      { ...dispatch, changedFiles: ["scripts/release/check-mac-dmg.ts"] },
      true,
    ],
    [
      "scoped branch touching Mac helper packaging",
      { ...dispatch, changedFiles: ["scripts/packaging/helper.ts"] },
      true,
    ],
    [
      "scoped branch touching bundled tools packaging",
      { ...dispatch, changedFiles: ["scripts/packaging/bundled-tools.ts"] },
      true,
    ],
    [
      "scoped branch touching unrelated docs",
      { ...dispatch, changedFiles: ["docs/glossary.md"] },
      false,
    ],
    ["unrelated group (voice)", { ...dispatch, dispatchGroup: "voice" }, false],
    [
      "filtered test run",
      { ...dispatch, filter: "scripts/release/check-mac-dmg.test.ts" },
      false,
    ],
    ["push to main (cache refresh only)", { eventName: "push" }, false],
  ] as const)("%s: %p", (_, input, planned) => {
    expect(isMacPackagedPlanned(input)).toBe(planned);
  });

  it("plans empty matrix for mac-e2e alone and binds promote/* to mac-slot-promote", () => {
    expect(
      planHostedMatrix({
        dispatchGroup: "mac-e2e",
        eventName: "workflow_dispatch",
      })
    ).toStrictEqual([]);
    expect(
      macConcurrencyGroupOf({
        ref: "refs/heads/promote/v0.15.0",
        runner: "macos-15",
      })
    ).toBe(MAC_PROMOTE_SLOT_GROUP);
  });
});
