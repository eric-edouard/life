// Read-only, synthetic diagnostics. Deliberately no check-trees writer or local gate bypass.
import { mkdir } from "node:fs/promises";

import { git } from "@life/server/src/core/git";

import { parseScriptArgs, startScriptProcess } from "../shared/script-cli";
import { mapPool } from "../shared/worker-pool";
import { checkCommands, TEST_ROOTS } from "./check-commands";
import {
  DESIGN_TESTS,
  readChangedPaths,
  SWIFT_DIR,
  scopedSteps,
  scopeOf,
  testRootsOf,
  WIRE_STATIC_TESTS,
} from "./check-scope";
import { SWIFT_SERIAL, swiftTargetsOf } from "./check-swift-targets";
import { LISTED_STEPS } from "./finding-classes";
import { prepareTestTimings } from "./slow-tests";
import { swiftGateStepsOf } from "./swift-check-steps";

const APPLE_LINT_FAIL_EXIT_CODE = 2;
const STATIC_CONCURRENCY = 4;
const MS_PER_SECOND = 1000;
const APPLE_LINT_STEPS = new Set([
  "swift format",
  "swiftlint",
  "swift ast",
  "swift ast fixtures",
]);
const APPLE_INDEX_STEPS = new Set(["periphery"]);
const LINUX_SWIFT_STATIC_STEPS = new Set(
  Object.keys(swiftGateStepsOf([], true, "linux"))
);
const SWIFT_CONTRACT_TESTS: string[] = [
  ...new Set([
    ...WIRE_STATIC_TESTS,
    ...DESIGN_TESTS,
    "./scripts/gates/phone-views-render.test.ts",
  ]),
];
const HTTP_ROUTE_FILE = /^apps\/server\/src\/host\/http\/[^/]+\.ts$/u;
const ROUTE_ADMISSION_TEST =
  "./apps/server/src/agent-service/registered-agent-tools/route-admission.test.ts";

const hostedGroups = {
  application: ["test"],
  apple: [
    "swift format",
    "swiftlint",
    "swift ast",
    "swift ast fixtures",
    "swift test",
    "swift test settings",
    "swift test life",
    "xcodebuild",
    "periphery",
  ],
  static: [
    "lint",
    "types",
    "design types",
    "fallow",
    "dupes",
    "identity test",
    "naming retirement",
    "openapi",
    "py compile",
    "what leaves",
    "swiftlint",
    "swift ast",
    "swift ast fixtures",
  ],
  voice: ["voice test"],
};

interface HostedStep {
  command: string[];
  name: string;
}

const hostedSteps = (
  group: string,
  platform = process.platform
): HostedStep[] => {
  const names = Object.entries(hostedGroups).find(
    ([key]) => key === group
  )?.[1];
  if (!names) {
    throw new Error("Unknown hosted check group");
  }
  const { steps, macSteps } = checkCommands(false);
  const available: Record<string, string[]> = {
    ...steps,
    ...macSteps,
    ...swiftGateStepsOf([], true, platform),
  };
  return names.map((name: string) => {
    const command = available[name];
    if (!command) {
      throw new Error(`Missing hosted command: ${name}`);
    }
    if (group === "apple" && name === "periphery") {
      return { command: [...command, "--reuse-indexes"], name };
    }
    return { command, name };
  });
};

const scopeAppleSteps = (
  baseSteps: HostedStep[],
  changed: string[]
): HostedStep[] => {
  const { targets } = swiftTargetsOf();
  return baseSteps.filter((step: HostedStep): boolean => {
    const targetName = SWIFT_SERIAL.find(
      (name: (typeof SWIFT_SERIAL)[number]): boolean => name === step.name
    );
    return targetName === undefined ? true : changed.some(targets[targetName]);
  });
};

const scopeApplicationSteps = async (
  baseSteps: HostedStep[],
  base: string,
  changed: string[],
  scope: NonNullable<ReturnType<typeof scopeOf>>
): Promise<HostedStep[]> => {
  const { steps, testStep, voiceTestStep } = checkCommands(false);
  const testRoots = await testRootsOf(TEST_ROOTS, changed);
  const scoped = scopedSteps(steps, changed, scope, {
    baseRef: base,
    live: [],
    testRoots,
    testStep,
    voiceTestStep,
  });
  const out: HostedStep[] = [];
  if (scoped.test) {
    out.push({ command: scoped.test, name: "test" });
  }
  if (scoped["static tests"]) {
    out.push({ command: scoped["static tests"], name: "static tests" });
  }
  return out.length > 0 ? out : baseSteps;
};

/** Scopes hosted steps to a PR diff using the same rules as `check.ts`; falls back to full on global changes. */
const scopedHostedSteps = async (
  group: string,
  base: string,
  changed: string[],
  platform = process.platform
): Promise<HostedStep[]> => {
  const baseSteps = hostedSteps(group, platform);
  if (!(base && changed.length > 0)) {
    return baseSteps;
  }
  const { testStep, voiceTestStep } = checkCommands(false);
  if (group === "static") {
    const hasSwift = changed.some((file: string): boolean =>
      SWIFT_DIR.test(file)
    );
    const hasHttpRoute = changed.some(
      (file: string): boolean =>
        HTTP_ROUTE_FILE.test(file) && !file.endsWith(".test.ts")
    );
    const neededSwift = new Set(
      Object.keys(swiftGateStepsOf(changed, false, platform))
    );
    const steps = baseSteps.filter(
      (step: HostedStep): boolean =>
        !LINUX_SWIFT_STATIC_STEPS.has(step.name) || neededSwift.has(step.name)
    );
    if (hasSwift) {
      steps.push({
        command: testStep(SWIFT_CONTRACT_TESTS, "static"),
        name: "swift contract tests",
      });
    }
    if (hasHttpRoute) {
      steps.push({
        command: testStep([ROUTE_ADMISSION_TEST], "static"),
        name: "route admission",
      });
    }
    return steps;
  }
  const scope = scopeOf(changed);
  if (!scope) {
    return baseSteps;
  }
  if (group === "apple") {
    return scopeAppleSteps(baseSteps, changed);
  }
  if (group === "voice") {
    const canScopeVoice =
      scope.voice &&
      scope.changed &&
      !scope.extra.includes("./apps/voice-server/");
    return canScopeVoice
      ? [{ command: voiceTestStep([`--changed=${base}`]), name: "voice test" }]
      : baseSteps;
  }
  if (group === "application") {
    return await scopeApplicationSteps(baseSteps, base, changed, scope);
  }
  return baseSteps;
};

const formatStepOutcome = (
  name: string,
  elapsed: string,
  code: number
): string => {
  let status = "passed";
  if (code !== 0) {
    status = LISTED_STEPS.has(name) ? `listed (${code})` : `failed (${code})`;
  }
  return `[${elapsed}s] ${name} ${status}\n::endgroup::\n`;
};

const emitListedHostedFailure = (
  name: string,
  code: number,
  combined: string
): void => {
  const lines = combined
    .split("\n")
    .map((line: string): string => line.trimEnd())
    .filter(Boolean);
  if (lines.length === 0) {
    process.stdout.write(`listed: ${name} exited ${code}\n`);
    return;
  }
  for (const line of lines) {
    process.stdout.write(
      line.startsWith("listed:") ? `${line}\n` : `listed: ${name}: ${line}\n`
    );
  }
};

const runHostedStep = async (
  { command, name }: HostedStep,
  isParallel: boolean
): Promise<number> => {
  const startedAt = performance.now();
  if (!isParallel) {
    process.stdout.write(`::group::${name}\n`);
    const child = startScriptProcess(command, {
      stderr: "inherit",
      stdout: "inherit",
    });
    const code = await child.exited;
    const elapsed = ((performance.now() - startedAt) / MS_PER_SECOND).toFixed(
      1
    );
    if (code !== 0 && LISTED_STEPS.has(name)) {
      process.stdout.write(`listed: ${name} exited ${code}\n`);
    }
    process.stdout.write(formatStepOutcome(name, elapsed, code));
    return code;
  }
  const child = startScriptProcess(command, {
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const elapsed = ((performance.now() - startedAt) / MS_PER_SECOND).toFixed(1);
  process.stdout.write(`::group::${name} (${elapsed}s)\n`);
  if (stdout) {
    process.stdout.write(stdout);
  }
  if (stderr) {
    process.stdout.write(stderr);
  }
  if (code !== 0 && LISTED_STEPS.has(name)) {
    emitListedHostedFailure(name, code, `${stdout}\n${stderr}`);
  }
  process.stdout.write(formatStepOutcome(name, elapsed, code));
  return code;
};

interface AppleStepPhases {
  builds: HostedStep[];
  indexScans: HostedStep[];
  linters: HostedStep[];
}

/** Splits Apple steps into fast read-only linters, bounded-parallel build/test targets, and post-build index scans. */
const partitionAppleSteps = (steps: readonly HostedStep[]): AppleStepPhases => {
  const linters: HostedStep[] = [];
  const builds: HostedStep[] = [];
  const indexScans: HostedStep[] = [];
  for (const step of steps) {
    if (APPLE_LINT_STEPS.has(step.name)) {
      linters.push(step);
    } else if (APPLE_INDEX_STEPS.has(step.name)) {
      indexScans.push(step);
    } else {
      builds.push(step);
    }
  }
  return { builds, indexScans, linters };
};

const runApplePhases = async (
  steps: readonly HostedStep[],
  failed: string[],
  runStep = runHostedStep
): Promise<"lint" | "ok" | "other"> => {
  const { linters, builds, indexScans } = partitionAppleSteps(steps);
  // Short-lived read-only linters run safely in parallel with buffered output.
  await Promise.all(
    linters.map(async (step: HostedStep): Promise<void> => {
      const code = await runStep(step, true);
      if (code !== 0 && !LISTED_STEPS.has(step.name)) {
        failed.push(step.name);
      }
    })
  );
  if (failed.length > 0) {
    return "lint";
  }
  // SwiftPM/Xcode spawn long-lived daemons (SWBBuildService) that can inherit piped stdout/stderr FDs
  // and block EOF forever. Keep builds and index scans on inherited stdio for streaming and reliability.
  const buildFailed: string[] = [];
  await mapPool(builds, 1, async (step): Promise<void> => {
    const code = await runStep(step, false);
    if (code !== 0) {
      buildFailed.push(step.name);
      failed.push(step.name);
    }
  });
  if (buildFailed.length === 0) {
    await mapPool(indexScans, 1, async (step): Promise<void> => {
      const code = await runStep(step, false);
      if (code !== 0) {
        failed.push(step.name);
      }
    });
  }
  return failed.length > 0 ? "other" : "ok";
};

interface SelectedHostedSteps {
  compareRef: string;
  isScoped: boolean;
  steps: HostedStep[];
}

/** Deterministic signature of selected steps and effective commands (normalizing `--changed=<ref>` across head/base). */
const scopeSignatureOf = (
  steps: readonly HostedStep[],
  compareRef = ""
): string => {
  const changedFlag = compareRef ? `--changed=${compareRef}` : "";
  const normalized = steps.map((step: HostedStep): [string, string[]] => [
    step.name,
    changedFlag
      ? step.command.map((arg: string): string =>
          arg === changedFlag ? "--changed=<diff>" : arg
        )
      : step.command,
  ]);
  return JSON.stringify(normalized);
};

const revParseSha = (cwd: string, rev: string): string => {
  const res = git(cwd, ["rev-parse", rev]);
  return res.exitCode === 0 ? res.stdout.toString().trim() : "";
};

const selectSteps = async (
  group: string,
  filter: string,
  base: string,
  head = "HEAD",
  cwd = "."
): Promise<SelectedHostedSteps> => {
  if (filter) {
    // A filter runs one Bun test file; any other group would run nothing and pass (19 Dec 2026: a filtered `apple`
    // dispatch went green without building Swift).
    if (group !== "application" && group !== "voice") {
      throw new Error(
        `a filter runs one Bun test file, only in the application or voice group, not ${group}`
      );
    }
    return {
      compareRef: "",
      isScoped: false,
      steps: [
        {
          command: ["bun", "test", "--isolate", "--timeout", "30000", filter],
          name: `filtered (${filter})`,
        },
      ],
    };
  }
  const targetHead = head.trim() || "HEAD";
  const changed = base
    ? readChangedPaths(cwd, `${base}...${targetHead}`)
    : undefined;
  if (changed && changed.length > 0) {
    const currentHeadSha = revParseSha(cwd, "HEAD");
    const baseSha = revParseSha(cwd, base);
    const compareRef =
      currentHeadSha !== "" &&
      currentHeadSha === baseSha &&
      targetHead !== base &&
      targetHead !== "HEAD"
        ? targetHead
        : base;
    return {
      compareRef,
      isScoped: true,
      steps: await scopedHostedSteps(group, compareRef, changed),
    };
  }
  return {
    compareRef: "",
    isScoped: false,
    steps: hostedSteps(group),
  };
};

if (import.meta.main) {
  const {
    positionals: [group],
    values,
  } = parseScriptArgs({
    allowPositionals: true,
    options: {
      base: { type: "string" },
      filter: { type: "string" },
      head: { type: "string" },
    },
    usage:
      "Usage: bun scripts/gates/hosted-check.ts <group> [--base <sha>] [--head <sha>] [--filter <path>]",
  });
  const filter = values.filter?.trim() ?? "";
  if (filter.startsWith("-")) {
    throw new Error("Hosted test filter must be a test path, not a flag");
  }
  const base = values.base?.trim() ?? "";
  const trimmedHead = values.head?.trim();
  const head =
    trimmedHead !== undefined && trimmedHead !== "" ? trimmedHead : "HEAD";
  const selected = await selectSteps(group ?? "", filter, base, head);
  if (
    !filter &&
    ((Bun.env.COMPARE_BASE !== undefined && Bun.env.COMPARE_BASE !== "") ||
      base !== "")
  ) {
    process.stdout.write(
      `scope ${group ?? ""} ${scopeSignatureOf(selected.steps, selected.compareRef)}\n`
    );
  }
  await mkdir(".build", { recursive: true });
  await prepareTestTimings();
  const failed: string[] = [];
  let appleOutcome: "lint" | "ok" | "other" = "ok";
  if (group === "apple" && !filter) {
    appleOutcome = await runApplePhases(selected.steps, failed);
  } else {
    const concurrency = group === "static" && !filter ? STATIC_CONCURRENCY : 1;
    const isParallel = concurrency > 1;
    await mapPool(selected.steps, concurrency, async (step): Promise<void> => {
      const code = await runHostedStep(step, isParallel);
      if (code !== 0 && !LISTED_STEPS.has(step.name)) {
        failed.push(step.name);
      }
    });
  }
  if (failed.length > 0) {
    if (appleOutcome === "lint") {
      // Preserve the exact `error: Failed hosted checks:` marker parsed by hosted-failures.ts, while exiting with
      // APPLE_LINT_FAIL_EXIT_CODE so portable.yml skips the post-failure Kit build fallback.
      process.stderr.write(
        `error: Failed hosted checks: ${failed.join(", ")}\n`
      );
      process.exitCode = APPLE_LINT_FAIL_EXIT_CODE;
    } else {
      throw new Error(`Failed hosted checks: ${failed.join(", ")}`);
    }
  }
}

export type { HostedStep, SelectedHostedSteps };
export {
  APPLE_LINT_FAIL_EXIT_CODE,
  hostedGroups,
  hostedSteps,
  partitionAppleSteps,
  runApplePhases,
  scopedHostedSteps,
  scopeSignatureOf,
  selectSteps,
};
