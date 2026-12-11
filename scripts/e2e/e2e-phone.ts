import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exec, execOk } from "@life/server/src/core/proc";
import { inHeavyLane } from "../gates/heavy-lane";
import { maskCredentials } from "../gates/scrub-check";
import { parseScriptArgs } from "../shared/script-cli";
import { DERIVED, RESULT } from "./e2e-dirs";
import {
  bootAsync,
  bootStatus,
  cleanTestingClones,
  cloneSimulator,
  grantAllPrivacy,
  recordVideo,
  setAppearance,
  shutdown,
  sourceStamp,
} from "./simulator";

// The iPhone app's end-to-end flows (apps/ios/LifeE2E): build once when what it reads changed, boot one cloned
// simulator, run the flows on it one after another, print failures only. In the sim lane, like every simulator job.
// Usage: `bun run e2e:phone [TestClass …]`.
await inHeavyLane("sim");

const IOS = join(import.meta.dir, "../..", "apps/ios");
const SOURCE = "iPhone 18 Pro";
const CLONES = ["e2e-1"];
const STAMP = join(DERIVED, "built");

/** The test class of a flow id (`O7` is `O7QueueTiedToItsLifeTests`, never `O70…`), or the name as given. */
const flowClass = (id: string) =>
  new RegExp(`class (${id}(?:[A-Z]\\w*)?Tests)\\b`).exec(
    readFileSync(join(IOS, "LifeE2E/Flows.swift"), "utf8")
  )?.[1] ?? id;
const t0 = performance.now();
const lap = (what: string) =>
  console.log(`${((performance.now() - t0) / 1000).toFixed(0)}s  ${what}`);

// What the build reads, as git sees it in this checkout (uncommitted and untracked files included, every kind of file):
// the iOS app's tree, its fixtures and Life's fonts (`assets/fonts`). Built again when it changed since the last build.
const builtKey = await sourceStamp();
const stale = () =>
  !existsSync(STAMP) || readFileSync(STAMP, "utf8") !== builtKey;

if (stale()) {
  await execOk(["xcodegen", "generate", "--quiet"], { cwd: IOS });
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
      `platform=iOS Simulator,name=${SOURCE}`,
      "-derivedDataPath",
      DERIVED,
      "-jobs",
      "8",
      "-skipPackagePluginValidation",
      "build-for-testing",
      "ARCHS=arm64",
      "ONLY_ACTIVE_ARCH=YES",
      "COMPILER_INDEX_STORE_ENABLE=NO",
    ],
    { cwd: IOS, timeout: 30 * 60_000 }
  );
  if (build.code !== 0) {
    const out = build.stdout + build.stderr;
    console.log(
      out
        .split("\n")
        .filter((l) => l.includes("error:"))
        .join("\n") || out.slice(-2000)
    );
    process.exit(1);
  }
  writeFileSync(STAMP, builtKey);
  lap("built");
}

// The clones, made once from the stock simulator and kept between runs, booted only during one: a booted simulator is
// about 300 processes (30 Nov).
const udids = await Promise.all(
  CLONES.map((name) => cloneSimulator(SOURCE, name))
);
let recording: ReturnType<typeof Bun.spawn> | undefined;
let cleaned = false;
const shutdownClones = async () => {
  if (cleaned) {
    return;
  }
  cleaned = true;
  await Promise.all(udids.map((d) => shutdown(d.udid)));
};
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    recording?.kill("SIGINT");
    shutdownClones().finally(() => process.exit(130));
  });
}
for (const d of udids) {
  if (d.state !== "Booted") {
    // biome-ignore lint/performance/noAwaitInLoops: sequential clone readiness
    await bootAsync(d.udid);
  }
  await grantAllPrivacy(d.udid);
  // The prototype is drawn dark; the app's Appearance is Auto, so the simulators are dark like it.
  await setAppearance(d.udid, "dark");
}
// One simulator, never xcodebuild's parallel clones: three workers booted three more simulators beside e2e-1, a run
// killed mid-test left its clones behind, and one run reached 633 simulator processes and a load of about 1,000 (30 Nov).
// A killed run's leftover clones go first.
for (const name of CLONES) {
  // biome-ignore lint/performance/noAwaitInLoops: sequential clone cleanup
  await cleanTestingClones(name);
}
const visible = udids[0]?.udid ?? "";
await bootStatus(visible);
lap("simulators ready");

// --watch <flow> (O7, or a class name): one visible simulator, animations on, a pause per step, recorded to
// docs/research/2026-11-26-ios-e2e/<flow>.mp4 (not committed).
const parsed = parseScriptArgs({
  allowPositionals: true,
  options: {
    watch: { type: "string" },
  },
  usage: "Usage: bun run e2e:phone [--watch <flow>] [TestClass …]",
});
const flow = parsed.values.watch ?? "";
const classes = (flow ? [flow] : parsed.positionals).map(flowClass);
if (flow) {
  await execOk(["open", "-a", "Simulator"]);
  const video = join(
    IOS,
    "../../../../docs/research/2026-11-26-ios-e2e",
    `${flow}.mp4`
  );
  recording = recordVideo(visible, video);
  process.env.TEST_RUNNER_E2E_WATCH = "1";
}
const only = classes.flatMap((c) => ["-only-testing", `LifeE2E/${c}`]);
rmSync(RESULT, { force: true, recursive: true });
let testRes: Awaited<ReturnType<typeof exec>>;
try {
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
  await shutdownClones();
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
const summary = JSON.parse(
  summaryRes.stdout.length > 0 ? summaryRes.stdout : "{}"
) as {
  passedTests?: number;
  totalTestCount?: number;
  testFailures?: { testName: string; failureText: string }[];
};
for (const f of summary.testFailures ?? []) {
  console.log(`${f.testName}: ${f.failureText}`);
}
// A name that matches no flow runs nothing, which xcodebuild calls a success.
const ok = testRes.code === 0 && (summary.totalTestCount ?? 0) > 0;
console.log(
  `${summary.passedTests ?? 0} of ${summary.totalTestCount ?? 0} flows passed`
);
lap(ok ? "passed" : "FAILED");
process.exit(ok ? 0 : 1);
