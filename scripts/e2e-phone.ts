import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DERIVED, RESULT, SHOTS } from "./e2e-dirs";
import { inHeavyLane } from "./heavy-lane";
import { APP_ID } from "./simulator";

// The iPhone app's end-to-end flows (apps/lifelog/apps/ios/LifelogE2E): build once when Swift changed, boot one cloned
// simulator, run the flows on it one after another, print failures only. In the heavy lane, like every simulator job.
// Usage: `bun run e2e:phone [TestClass …]`. The check runs the green parity rows' flows (`bun run parity --gate`).
await inHeavyLane();

const IOS = join(import.meta.dir, "..", "apps/lifelog/apps/ios");
const SOURCE = "iPhone 18 Pro";
const CLONES = ["e2e-1"];
const STAMP = join(DERIVED, "built");

/** The test class of a flow id (`O7` is `O7QueueTiedToItsLifeTests`), or the name as given. */
const flowClass = (id: string) =>
  new RegExp(`class (${id}\\w*Tests)\\b`).exec(
    readFileSync(join(IOS, "LifelogE2E/Flows.swift"), "utf8")
  )?.[1] ?? id;
const run = (cmd: string[], cwd = IOS) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(cmd, { cwd });
  return { ok: exitCode === 0, out: stdout.toString() + stderr.toString() };
};
const t0 = performance.now();
const lap = (what: string) =>
  console.log(`${((performance.now() - t0) / 1000).toFixed(0)}s  ${what}`);

// Build when a Swift, project or fixture file is newer than the last build.
const stale = () =>
  !existsSync(STAMP) ||
  run([
    "find",
    ".",
    "../../fixtures/wire",
    "-newer",
    STAMP,
    "(",
    "-name",
    "*.swift",
    "-o",
    "-name",
    "project.yml",
    "-o",
    "-name",
    "*.json",
    ")",
    "-not",
    "-path",
    "*/.build/*",
    "-not",
    "-path",
    "*.xcodeproj/*",
  ]).out.trim() !== "";

if (stale()) {
  run(["xcodegen", "generate", "--quiet"]);
  const build = run([
    "xcodebuild",
    "-project",
    "Lifelog.xcodeproj",
    "-scheme",
    "Lifelog",
    "-configuration",
    "Debug",
    "-destination",
    `platform=iOS Simulator,name=${SOURCE}`,
    "-derivedDataPath",
    DERIVED,
    "build-for-testing",
  ]);
  if (!build.ok) {
    console.log(
      build.out
        .split("\n")
        .filter((l) => l.includes("error:"))
        .join("\n") || build.out.slice(-2000)
    );
    process.exit(1);
  }
  run(["touch", STAMP]);
  lap("built");
}

// The clones, made once from the stock simulator and kept between runs, booted only during one: a booted simulator is
// about 300 processes (30 Nov).
const devices = JSON.parse(
  run(["xcrun", "simctl", "list", "devices", "-j"]).out
).devices as Record<string, { name: string; udid: string; state: string }[]>;
const all = Object.values(devices).flat();
const udids = CLONES.map((name) => {
  const have = all.find((d) => d.name === name);
  if (have) {
    return have;
  }
  const source = all.find((d) => d.name === SOURCE);
  if (!source) {
    throw new Error(`no ${SOURCE} simulator`);
  }
  run(["xcrun", "simctl", "shutdown", source.udid]); // a clone needs its source shut down
  const made = run(["xcrun", "simctl", "clone", source.udid, name]).out.trim();
  return { name, state: "Shutdown", udid: made };
});
for (const d of udids) {
  if (d.state !== "Booted") {
    run(["xcrun", "simctl", "boot", d.udid]);
  }
  run(["xcrun", "simctl", "privacy", d.udid, "grant", "all", APP_ID]);
  // The prototype is drawn dark; the app's Appearance is Auto, so the simulators are dark like it.
  run(["xcrun", "simctl", "ui", d.udid, "appearance", "dark"]);
}
// One simulator, never xcodebuild's parallel clones: three workers booted three more simulators beside e2e-1, a run
// killed mid-test left its clones behind, and one run reached 633 simulator processes and a load of about 1,000 (30 Nov).
// A killed run's leftover clones go first.
for (const name of CLONES) {
  // stdout alone: simctl also writes its JSON to stderr, after a line naming the testing set.
  const left = JSON.parse(
    Bun.spawnSync([
      "xcrun",
      "simctl",
      "--set",
      "testing",
      "list",
      "devices",
      "-j",
    ]).stdout.toString() || "{}"
  ).devices as Record<string, { name: string; udid: string }[]> | undefined;
  for (const d of Object.values(left ?? {}).flat()) {
    if (d.name.endsWith(` of ${name}`)) {
      run(["xcrun", "simctl", "--set", "testing", "shutdown", d.udid]);
      run(["xcrun", "simctl", "--set", "testing", "delete", d.udid]);
    }
  }
}
const visible = udids[0]?.udid ?? "";
run(["xcrun", "simctl", "bootstatus", visible]);
lap("simulators ready");

// --watch <flow> (O7, or a class name): one visible simulator, animations on, a pause per step, recorded to
// docs/research/2026-11-26-ios-e2e/<flow>.mp4 (not committed).
const args = process.argv.slice(2);
const at = args.indexOf("--watch");
const flow = at < 0 ? "" : args[at + 1];
const classes = at < 0 ? args : [flowClass(flow ?? "")];
let recording: ReturnType<typeof Bun.spawn> | undefined;
if (flow) {
  run(["open", "-a", "Simulator"]);
  const video = join(
    IOS,
    "../../../../docs/research/2026-11-26-ios-e2e",
    `${flow}.mp4`
  );
  recording = Bun.spawn([
    "xcrun",
    "simctl",
    "io",
    visible,
    "recordVideo",
    "--force",
    video,
  ]);
  process.env.TEST_RUNNER_E2E_WATCH = "1";
}
process.env.TEST_RUNNER_PARITY_SHOTS = SHOTS;
const only = classes.flatMap((c) => ["-only-testing", `LifelogE2E/${c}`]);
run(["rm", "-rf", RESULT]);
const test = run([
  "xcodebuild",
  "test-without-building",
  "-project",
  "Lifelog.xcodeproj",
  "-scheme",
  "Lifelog",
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
]);
await Bun.write(join(DERIVED, "last.log"), test.out);
recording?.kill("SIGINT");
for (const d of udids) {
  run(["xcrun", "simctl", "shutdown", d.udid]);
}
const lines = test.out.split("\n");
if (!test.ok) {
  const summary = JSON.parse(
    Bun.spawnSync([
      "xcrun",
      "xcresulttool",
      "get",
      "test-results",
      "summary",
      "--path",
      RESULT,
    ]).stdout.toString() || "{}"
  );
  for (const f of summary.testFailures ?? []) {
    console.log(`${f.testName}: ${f.failureText}`);
  }
}
console.log(
  lines.filter((l) => l.includes("Executed ")).at(-1) ?? test.out.slice(-1500)
);
lap(test.ok ? "passed" : "FAILED");
process.exit(test.ok ? 0 : 1);
