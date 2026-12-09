import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DERIVED, RESULT } from "./e2e-dirs";
import { inHeavyLane } from "./heavy-lane";
import { APP_ID } from "./simulator";

// The iPhone app's end-to-end flows (apps/voice/apps/ios/LifeE2E): build once when what it reads changed, boot one cloned
// simulator, run the flows on it one after another, print failures only. In the sim lane, like every simulator job.
// Usage: `bun run e2e:phone [TestClass …]`.
await inHeavyLane("sim");

const IOS = join(import.meta.dir, "..", "apps/voice/apps/ios");
const SOURCE = "iPhone 18 Pro";
const CLONES = ["e2e-1"];
const STAMP = join(DERIVED, "built");

/** The test class of a flow id (`O7` is `O7QueueTiedToItsLifeTests`, never `O70…`), or the name as given. */
const flowClass = (id: string) =>
  new RegExp(`class (${id}(?:[A-Z]\\w*)?Tests)\\b`).exec(
    readFileSync(join(IOS, "LifeE2E/Flows.swift"), "utf8")
  )?.[1] ?? id;
const run = (cmd: string[], cwd = IOS) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(cmd, { cwd });
  return { ok: exitCode === 0, out: stdout.toString() + stderr.toString() };
};
const t0 = performance.now();
const lap = (what: string) =>
  console.log(`${((performance.now() - t0) / 1000).toFixed(0)}s  ${what}`);

// What the build reads, as git sees it in this checkout (uncommitted and untracked files included, every kind of file):
// the iOS app's tree, its fixtures and Life's fonts (`assets/fonts`). Built again when it changed since the last build.
const INPUTS = [
  ".",
  "../../fixtures/wire",
  "../../fixtures/e2e",
  "../../../../assets/fonts",
];
const gitOnInputs = (...words: string[]) =>
  run(["git", ...words, "--", ...INPUTS]).out;
const untracked = gitOnInputs(
  "ls-files",
  "--others",
  "--exclude-standard",
  "-z"
)
  .split("\0")
  .filter(Boolean);
const key = new Bun.CryptoHasher("sha256")
  .update(gitOnInputs("ls-files", "--stage"))
  .update(gitOnInputs("diff", "--binary"))
  .update(untracked.join("\0"));
for (const f of untracked) {
  key.update(readFileSync(join(IOS, f)));
}
const builtKey = key.digest("hex");
const stale = () =>
  !existsSync(STAMP) || readFileSync(STAMP, "utf8") !== builtKey;

if (stale()) {
  run(["xcodegen", "generate", "--quiet"]);
  const build = run([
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
  writeFileSync(STAMP, builtKey);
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
let recording: ReturnType<typeof Bun.spawn> | undefined;
let cleaned = false;
const shutdownClones = () => {
  if (cleaned) {
    return;
  }
  cleaned = true;
  for (const d of udids) {
    run(["xcrun", "simctl", "shutdown", d.udid]);
  }
};
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    recording?.kill("SIGINT");
    shutdownClones();
    process.exit(130);
  });
}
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
const classes = (at < 0 ? args : [flow ?? ""]).map(flowClass);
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
const only = classes.flatMap((c) => ["-only-testing", `LifeE2E/${c}`]);
run(["rm", "-rf", RESULT]);
let test: { ok: boolean; out: string };
try {
  test = run([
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
  ]);
  await Bun.write(join(DERIVED, "last.log"), test.out);
} finally {
  recording?.kill("SIGINT");
  shutdownClones();
}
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
) as {
  passedTests?: number;
  totalTestCount?: number;
  testFailures?: { testName: string; failureText: string }[];
};
for (const f of summary.testFailures ?? []) {
  console.log(`${f.testName}: ${f.failureText}`);
}
// A name that matches no flow runs nothing, which xcodebuild calls a success.
const ok = test.ok && (summary.totalTestCount ?? 0) > 0;
console.log(
  `${summary.passedTests ?? 0} of ${summary.totalTestCount ?? 0} flows passed`
);
lap(ok ? "passed" : "FAILED");
process.exit(ok ? 0 : 1);
