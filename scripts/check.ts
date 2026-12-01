// `bun run check`: the single quality gate. Runs every step concurrently and fails fast.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { hold } from "@life/server/src/core/lock";
import { isLandingBranch, readCheckScope, scopedSteps } from "./check-scope";
import { hasPassed, readCleanTree, recordPassed } from "./check-trees";
import { GATE_SKIPPED } from "./e2e-dirs";
import { inHeavyLane } from "./heavy-lane";
import { startStep } from "./run-step";

// A landing (its branch holds land.ts's landing lock, or a land-lane job) runs the whole check, Swift builds included,
// in the land lane; `--full` runs it whole elsewhere. Any other run is scoped to the branch's diff (check-scope.ts).
const branch = (
  await Bun.$`git branch --show-current`.nothrow().quiet().text()
).trim();
const landing =
  process.env.HEAVY_LANE === "land" || isLandingBranch(branch, tmpdir());
await inHeavyLane(landing ? "land" : "");
// One check at a time on a machine: several worktrees' gates at once load it until time-limited tests fail.
await hold("check", process.cwd(), 5000);

const commonDir = (
  await Bun.$`git rev-parse --path-format=absolute --git-common-dir`.text()
).trim();
const lifelog = "apps/lifelog";
const ios = `${lifelog}/apps/ios`;
const mac = `${lifelog}/apps/mac-quiet`;
const lifeMac = "apps/mac";

// The gate builds Debug only, and install:phone builds Release, so a preview using a DEBUG-only
// helper (`.previewProcessing()`, `.preview()`) breaks the phone install. Every #Preview sits
// inside `#if DEBUG`. ponytail: previews only; a Release compile catches any DEBUG-only symbol
// but adds 4 to 17 s to the gate.
const debugOnlyPreviews = `
FNR == 1 { depth = 0 }
/^[ \\t]*#if/ { debug[++depth] = $0 ~ /#if[ \\t]+DEBUG([^A-Za-z0-9_]|$)/ }
/^[ \\t]*#else/ { debug[depth] = 0 }
/^[ \\t]*#endif/ { depth-- }
/^[ \\t]*#Preview/ {
  inside = 0
  for (i = 1; i <= depth; i++) if (debug[i]) inside = 1
  if (!inside) { print FILENAME ":" FNR ": #Preview outside #if DEBUG"; failed = 1 }
}
END { exit failed }`;

// Notes each test file as it starts, for the stuck report (`run-step.ts`).
const noteTestFile = ["--preload", "./scripts/note-test-file.ts"];
// 8 workers: 34 s instead of 84 s one file at a time (21 Nov); more would only load the Mac further. 30 s a test:
// bun's 5 s default timed out healthy tests whenever the Mac was loaded, failing whole pushes and trains (21 Nov).
const testStep = (paths: string[]) => [
  "bun",
  "test",
  "--parallel=8",
  "--timeout",
  "30000",
  ...noteTestFile,
  `--timings=${join(commonDir, "life-test-timings.json")}`,
  ...paths,
];

const BIOME = ["bun", "x", "--bun", "ultracite", "check"];
const whole: Record<string, string[]> = {
  biome: BIOME,
  cases: ["bun", "scripts/cases-check.ts"],
  "design types": ["bun", "x", "--bun", "tsc", "--noEmit", "-p", "apps/design"],
  fallow: ["bun", "x", "--bun", "fallow", "--fail-on-issues"],
  // The identity service's real test needs the models (its AGENTS.md); these need none.
  "identity test": [
    "python3",
    "-m",
    "unittest",
    "discover",
    "-s",
    `${lifelog}/apps/identity`,
    "-p",
    "test_contract.py",
  ],
  "lifelog test": [
    "bun",
    "test",
    "--parallel=8",
    `--timings=${join(commonDir, "life-voice-timings.json")}`,
    "--timeout",
    "60000",
    ...noteTestFile,
    `./${lifelog}/apps/server/`,
    `./${lifelog}/apps/stt-bench/`,
    `./${lifelog}/packages/`,
  ],
  openapi: ["bun", `${lifelog}/apps/server/scripts/openapi.ts`, "--check"],
  "py compile": [
    "python3",
    "-m",
    "py_compile",
    `${lifelog}/apps/identity/test_app.py`,
  ],
  // Vendored skills are upstream text.
  scrub: ["bun", "scripts/scrub-check.ts", ":!.claude/skills"],
  test: testStep([
    "./apps/server/src/",
    "./scripts/",
    "./apps/edge/",
    "./apps/design/",
  ]),
  types: [
    "bun",
    "x",
    "--bun",
    "tsc",
    "--noEmit",
    "--incremental",
    "--tsBuildInfoFile",
    ".build/tsbuildinfo",
  ],
  // Replays his answered voices (on his Mac only) against the committed counts.
  "voice eval": [
    "bun",
    `${lifelog}/apps/server/scripts/eval-voices.ts`,
    "--check",
  ],
};

// The phone, the Mac helper and Life.app build on a Mac only, and only when a branch touches them or what they
// read; otherwise the gate says it skipped them. The Android app is parked: its own gradle build, outside the gate.
const macSteps: Record<string, string[]> = {
  "debug previews": [
    "awk",
    debugOnlyPreviews,
    ...new Bun.Glob(`${ios}/**/*.swift`).scanSync(),
  ],
  // Life.app's Swift (Sparkle fetched first, as `scripts/app.ts` does).
  "parity gate": ["bun", "scripts/parity.ts", "--gate"],
  "swift build life": [
    "sh",
    "-c",
    `bun scripts/app.ts --sparkle && swift build --package-path ${lifeMac} --scratch-path .build/life-mac --quiet`,
  ],
  "swift format": [
    "swift",
    "format",
    "lint",
    "--strict",
    "--recursive",
    "--parallel",
    ios,
    mac,
    lifeMac,
  ],
  "swift test": [
    "swift",
    "test",
    "--package-path",
    `${ios}/Kit`,
    "--scratch-path",
    ".build/kit",
    "--quiet",
  ],
  "swift test mac": [
    "swift",
    "test",
    "--package-path",
    mac,
    "--scratch-path",
    ".build/mac-quiet",
    "--quiet",
  ],
  xcodebuild: [
    "sh",
    "-c",
    `cd '${ios}' && xcodegen generate --quiet && xcodebuild -project Lifelog.xcodeproj -scheme Lifelog -destination 'generic/platform=iOS Simulator' -derivedDataPath '${process.cwd()}/.build/DerivedData' -quiet build CODE_SIGNING_ALLOWED=NO ARCHS=arm64 ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO`,
  ],
};
// The phone's, the helper's and Life.app's Swift, and what they read from the server (its wire fixtures and openapi.json).
const SWIFT =
  /^apps\/(mac\/|lifelog\/(apps\/ios|apps\/mac-quiet|fixtures|apps\/server\/openapi\.json))/;
// And every server file the phone's tests read by path (ContractTests' mirrored enums): a change there can break them.
const testReads = new Set(
  Array.from(new Bun.Glob(`${ios}/Kit/Tests/**/*.swift`).scanSync())
    .flatMap((f) => [
      ...readFileSync(f, "utf8").matchAll(
        /"([\w.-]+\/[\w./-]+\.(?:ts|json))"/g
      ),
    ])
    .map((m) => m[1])
);
const isSwiftRead = (f: string) =>
  f === "tools/compile-cache.xcconfig" ||
  f === "scripts/check.ts" ||
  SWIFT.test(f) ||
  [...testReads].some((r) => f.endsWith(`/${r}`));
// The steps that read his data outside the tree: a clean tree that passed (as fully as this run would) runs only these
// again (`--unless-passed`, below).
const SELECTION_ERROR = /^error: --changed:.*$/m;
const LIVE = ["cases", "scrub", "voice eval"];
mkdirSync(".build", { recursive: true });
const scope = readCheckScope();
const needsFull = landing || process.argv.includes("--full") || !scope;
if (await runCheck(needsFull)) {
  console.log("- test selection failed; running the whole check");
  await runCheck(true);
}

function swiftSkipReason(full: boolean, changed?: string[]) {
  if (process.platform !== "darwin") {
    return "needs macOS";
  }
  if (changed && !changed.some(isSwiftRead)) {
    return "no change to the phone, the helper or what they read";
  }
  if (!full) {
    // A branch's pushes before it lands (his yes of 21 Nov): the Swift builds run once, on the landing push.
    return "runs on the landing push (or --full)";
  }
  return null;
}

function addMacSteps(steps: Record<string, string[]>) {
  // Swift compilation uses every core. Run the builds one after another so they
  // and the server tests are not all starved at once (load 188 with 0% idle at a landing, 21 Nov).
  const SERIAL = [
    "swift test",
    "swift test mac",
    "swift build life",
    "xcodebuild",
    "parity gate",
  ];
  const quoted = (cmd: string[]) =>
    cmd.map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(" ");
  for (const [name, cmd] of Object.entries(macSteps)) {
    if (!SERIAL.includes(name)) {
      steps[name] = cmd;
    }
  }
  const timed = `: > .build/swift-times.log || exit 1
  run() {
    local name=$1 start=$SECONDS
    shift
    "$@"
    local code=$?
    echo "timing: $name $((SECONDS-start)) s" | tee -a .build/swift-times.log
    return "$code"
  }`;
  steps["swift builds"] = [
    "bash",
    "-c",
    [
      timed,
      ...SERIAL.map((name) => {
        const run = `run ${quoted([name, ...(macSteps[name] ?? [])])}`;
        // Only parity's exit code can mean "skipped".
        return name === "parity gate" ? run : `${run} || exit 1`;
      }),
    ].join("\n"),
  ];
}

async function runCheck(full: boolean) {
  let steps = { ...whole };
  if (full) {
    // Scoped pushes share each suite's history read-only. Only the serialized full runs update it.
    for (const name of ["test", "lifelog test"]) {
      steps[name] = [...(whole[name] ?? []), "--update-timings"];
    }
  }
  const changed = scope?.files;
  if (!full && scope) {
    steps = scopedSteps(steps, scope, {
      isPresent: existsSync,
      live: LIVE,
      testStep,
    });
    console.log(`- scoped to the diff: ${Object.keys(steps).join(", ")}`);
  }
  const why = swiftSkipReason(full, changed);
  const tree = readCleanTree(".");
  const swift = why === null;
  const passed =
    tree !== null &&
    process.argv.includes("--unless-passed") &&
    hasPassed(".", tree, full);
  if (passed) {
    console.log(`- tree ${tree.slice(0, 12)} passed: only ${LIVE.join(", ")}`);
    steps = Object.fromEntries(
      Object.entries(steps).filter(([name]) => LIVE.includes(name))
    );
  } else if (swift) {
    addMacSteps(steps);
  } else {
    for (const name of Object.keys(macSteps)) {
      console.log(`- ${name}: skipped, ${why}`);
    }
  }

  const { paritySkipped, selectionFailed } = await runSteps(steps);
  if (selectionFailed) {
    return true;
  }

  // Recorded only when nothing changed while it ran.
  if (!passed && tree && tree === readCleanTree(".")) {
    recordPassed(".", tree, full && !paritySkipped);
  }
  return false;
}

async function runSteps(steps: Record<string, string[]>) {
  // Only the current failures stay in derived/check.
  await rm("derived/check", { force: true, recursive: true });

  // Wall-clock limits, so no step holds the machine-wide lock for good: about four times the slowest run seen on the
  // loaded Mac (tests 155 s, the Swift chain 429 s, 28 Nov).
  const limitMinutes = (name: string) => (name === "swift builds" ? 30 : 10);
  const started = performance.now();
  const procs = Object.entries(steps).map(([name, cmd]) => ({
    name,
    ...startStep(
      cmd,
      limitMinutes(name) * 60_000,
      `${process.cwd()}/derived/check/running/${name}`
    ),
  }));

  // A step leads its own process group and its descendants die with it (sh -> xcodebuild), so none is left holding a
  // lock for the next run.
  function killAll() {
    for (const { kill } of procs) {
      kill();
    }
  }

  let paritySkipped = false;
  let selectionFailed = false;
  const results = procs.map(async ({ name, result }) => {
    const { code, output } = await result;
    if (name === "swift builds") {
      for (const timing of output
        .split("\n")
        .filter((line) => line.startsWith("timing: "))) {
        console.log(timing);
      }
    }
    if (name === "swift builds" && code === GATE_SKIPPED) {
      paritySkipped = true;
      console.log(
        `- parity gate: ${output.split("\n").find((line) => line.startsWith("skipped:")) ?? "skipped"}`
      );
      return;
    }
    const selectionError = SELECTION_ERROR.exec(output);
    if (
      code !== 0 &&
      selectionError &&
      steps[name]?.some((arg) => arg.startsWith("--changed="))
    ) {
      console.error(selectionError[0]);
      selectionFailed = true;
      return;
    }
    if (code === 0) {
      console.log(
        `✓ ${name} (${((performance.now() - started) / 1000).toFixed(1)} s)`
      );
      return;
    }
    const log = `derived/check/${name}.log`;
    await Bun.write(log, output);
    console.error(
      `✗ ${name} (full log: ${log})\n${output.trim().split("\n").slice(-20).join("\n")}`
    );
    killAll();
    process.exit(1);
  });

  // Detached steps no longer get the terminal's Ctrl-C, so pass it on.
  const interrupted = () => {
    killAll();
    process.exit(130);
  };
  process.on("SIGINT", interrupted);

  await Promise.all(results);
  process.off("SIGINT", interrupted);
  return { paritySkipped, selectionFailed };
}
