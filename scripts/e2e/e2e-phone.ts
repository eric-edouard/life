import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exec, execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import { inHeavyLane } from "../gates/heavy-lane";
import { maskCredentials } from "../gates/scrub-check";
import { parseScriptArgs } from "../shared/script-cli";
import { DERIVED, RESULT } from "./e2e-dirs";
import {
  bootAsync,
  bootStatus,
  checkSimulatorCapacity,
  cleanTestingClones,
  grantAllPrivacy,
  PHONE_TEST_NAME,
  phoneTestSimulator,
  recordVideo,
  setAppearance,
  showSoftwareKeyboard,
  shutdown,
  sourceStamp,
} from "./simulator";

// The iPhone app's end-to-end flows (apps/ios/LifeE2E): build once when what it reads changed, boot one dedicated
// simulator, run the flows on it one after another, print failures only. In the sim lane, like every simulator job.
// Usage: `bun run e2e:phone [TestClass …]`.
if (process.env.CI !== "true") {
  await inHeavyLane("sim");
}
await checkSimulatorCapacity();

const REPO_ROOT = join(import.meta.dir, "../..");
const IOS = join(REPO_ROOT, "apps/ios");
const XCODEGEN_CACHE = join(REPO_ROOT, ".build/xcodegen-cache");
const SOURCE_PACKAGES = join(REPO_ROOT, ".build/SourcePackages");
const STAMP = join(DERIVED, "built");

/** The test class of a flow id (`O7` is `O7QueueTiedToItsLifeTests`, never `O70…`), or the name as given. */
const flowClass = (id: string) =>
  new RegExp(`class (${id}(?:[A-Z]\\w*)?Tests)\\b`).exec(
    readFileSync(join(IOS, "LifeE2E/Flows.swift"), "utf8")
  )?.[1] ?? id;
// --watch <flow> (O7, or a class name): animations on, a pause per step, recorded to
// docs/research/2026-11-26-ios-e2e/<flow>.mp4 (not committed).
const parsed = parseScriptArgs({
  allowPositionals: true,
  options: {
    watch: { type: "string" },
    // A simulator of another iOS version (the lowest supported, 26.5), made once by hand, shut down: runs there.
    udid: { type: "string" },
  },
  usage:
    "Usage: bun run e2e:phone [--watch <flow>] [--udid <simulator>] [TestClass …]",
});
const flow = parsed.values.watch ?? "";
const classes = (flow ? [flow] : parsed.positionals).map(flowClass);

const t0 = performance.now();
const lap = (what: string) =>
  process.stdout.write(
    `${((performance.now() - t0) / 1000).toFixed(0)}s  ${what}\n`
  );

// What the build reads, as git sees it in this checkout (uncommitted and untracked files included, every kind of file):
// the iOS app's tree, its fixtures and Life's fonts (`assets/fonts`). Built again when it changed since the last build.
const builtKey = await sourceStamp();
// Also when the project is gone: a cleaned checkout keeps its last build, and every flow then ran nothing.
const PROJECT = join(IOS, "Life.xcodeproj/project.pbxproj");
const stale = () =>
  !(existsSync(STAMP) && existsSync(PROJECT)) ||
  readFileSync(STAMP, "utf8") !== builtKey;

const visible = parsed.values.udid ?? (await phoneTestSimulator());
let recording: ReturnType<typeof Bun.spawn> | undefined;
let stopping: ReturnType<typeof shutdown> | undefined;
const stopPhone = () => {
  stopping ??= shutdown(visible);
  return stopping;
};
let booted = false;
const stopBootedPhone = async () => {
  if (booted) {
    await stopPhone();
  }
};
const startBoot = async () => {
  if (booted) {
    return;
  }
  await bootAsync(visible);
  booted = true;
  const onSignal = (): void => {
    recording?.kill("SIGINT");
    void stopPhone()
      .catch(() => undefined)
      .finally(() => {
        process.exit(130);
      });
  };
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, onSignal);
  }
};

let testRes: Awaited<ReturnType<typeof exec>>;
try {
  if (stale()) {
    if (!existsSync(PROJECT)) {
      rmSync(XCODEGEN_CACHE, { force: true });
    }
    await execOk(
      [
        "xcodegen",
        "generate",
        "--quiet",
        "--use-cache",
        "--cache-path",
        XCODEGEN_CACHE,
      ],
      { cwd: IOS, timeout: 5 * 60_000 }
    );
    // On CI, start cold-booting the simulator after xcodegen so it never starves xcodegen on a 3-vCPU runner,
    // while still overlapping boot with xcodebuild build-for-testing.
    if (process.env.CI === "true") {
      await startBoot();
    }
    const ciBuildFlags =
      process.env.CI === "true"
        ? [
            ...(existsSync(SOURCE_PACKAGES)
              ? [
                  "-clonedSourcePackagesDirPath",
                  SOURCE_PACKAGES,
                  "-skipPackageUpdates",
                  "-onlyUsePackageVersionsFromResolvedFile",
                ]
              : []),
          ]
        : [];
    const build = await exec(
      [
        "xcodebuild",
        "-project",
        "Life.xcodeproj",
        "-scheme",
        "Life",
        "-configuration",
        "Debug",
        "-destination",
        `platform=iOS Simulator,id=${visible}`,
        "-derivedDataPath",
        DERIVED,
        ...ciBuildFlags,
        "-jobs",
        "8",
        "-skipPackagePluginValidation",
        "build-for-testing",
        ...(process.env.CI === "true"
          ? [
              "CODE_SIGNING_ALLOWED=NO",
              "TOOLCHAINS=com.apple.dt.toolchain.XcodeDefault",
            ]
          : []),
        "ARCHS=arm64",
        "ONLY_ACTIVE_ARCH=YES",
        `COMPILER_INDEX_STORE_ENABLE=${process.env.CI === "true" ? "YES" : "NO"}`,
      ],
      { cwd: IOS, timeout: 30 * 60_000 }
    );
    if (build.code !== 0) {
      const out = build.stdout + build.stderr;
      process.stdout.write(
        `${
          out
            .split("\n")
            .filter((l) => l.includes("error:"))
            .join("\n") || out.slice(-2000)
        }\n`
      );
      await stopBootedPhone();
      process.exit(1);
    }
    writeFileSync(STAMP, builtKey);
    lap("built");
  }

  // A concurrent boot must fail before this runner takes responsibility for shutdown.
  await startBoot();
  await bootStatus(visible);
  await grantAllPrivacy(visible);
  await setAppearance(visible, "dark");
  await showSoftwareKeyboard(visible);
  // Keep parallel testing off and clear only this runner's leftover xcodebuild clones.
  await cleanTestingClones(PHONE_TEST_NAME);
  lap("simulators ready");

  if (flow) {
    const video = join(
      IOS,
      "../../docs/research/2026-11-26-ios-e2e",
      `${flow}.mp4`
    );
    recording = recordVideo(visible, video);
    process.env.TEST_RUNNER_E2E_WATCH = "1";
  }
  const only = classes.flatMap((c) => ["-only-testing", `LifeE2E/${c}`]);
  rmSync(RESULT, { force: true, recursive: true });
  testRes = await exec(
    [
      "xcodebuild",
      "test-without-building",
      "-project",
      "Life.xcodeproj",
      "-scheme",
      "Life",
      "-derivedDataPath",
      DERIVED,
      "-destination",
      `platform=iOS Simulator,id=${visible}`,
      "-resultBundlePath",
      RESULT,
      "-parallel-testing-enabled",
      "NO",
      "-collect-test-diagnostics",
      "never",
      "-test-timeouts-enabled",
      "YES",
      "-default-test-execution-time-allowance",
      "60",
      ...only,
    ],
    { cwd: IOS, timeout: 30 * 60_000 }
  );
  await Bun.write(
    join(DERIVED, "last.log"),
    maskCredentials(testRes.stdout + testRes.stderr)
  );
} finally {
  recording?.kill("SIGINT");
  await stopBootedPhone();
}
const summaryRes = await exec([
  "xcrun",
  "xcresulttool",
  "get",
  "test-results",
  "summary",
  "--path",
  RESULT,
]);
const summary = z
  .object({
    passedTests: z.number().optional(),
    testFailures: z
      .array(z.object({ failureText: z.string(), testName: z.string() }))
      .optional(),
    totalTestCount: z.number().optional(),
  })
  .parse(JSON.parse(summaryRes.stdout.length > 0 ? summaryRes.stdout : "{}"));
for (const f of summary.testFailures ?? []) {
  process.stdout.write(`${f.testName}: ${f.failureText}\n`);
}
// A name that matches no flow runs nothing, which xcodebuild calls a success.
const ok = testRes.code === 0 && (summary.totalTestCount ?? 0) > 0;
process.stdout.write(
  `${summary.passedTests ?? 0} of ${summary.totalTestCount ?? 0} flows passed\n`
);
lap(ok ? "passed" : "FAILED");
process.exit(ok ? 0 : 1);
