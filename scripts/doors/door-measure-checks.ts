// Fixed static check helpers for post-land door measurement: repo gate test selection,
// JUnit failure parsing, wall-timeout detection, and structured first-failure-line extraction.

import { access, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { sliceWellFormedOf } from "@life/server/src/core/clip-words";
import {
  DESIGN_TESTS,
  isDesignFile,
  isSwiftWire,
  NON_IMPORT_EDGES,
  PRODUCTION_STATIC_TESTS,
  SWIFT_DIR,
  WIRE_STATIC_TESTS,
} from "../gates/check-scope";
import { execSyncResult } from "../shared/script-cli";
import { mapPool } from "../shared/worker-pool";

type CheckName = "biome" | "dupes" | "gate-tests" | "naming";
type FailureOrigin = "inherited" | "new";
type CheckResult = "fail" | "pass" | "timeout";

interface CheckMeasurement {
  firstFailureLine?: string;
  origin?: FailureOrigin;
  result: CheckResult;
  wallMs: number;
}

interface MeasureTimeouts {
  biomeMs: number;
  dupesMs: number;
  gateTestsMs: number;
  installMs: number;
  namingMs: number;
}

interface CommandResult {
  code: number;
  stderr: string;
  stdout: string;
}

interface CommandRun {
  isTimedOut: boolean;
  result: CommandResult;
  timeoutMs: number;
  wallMs: number;
}

interface JunitFailure {
  file: string;
  line: string;
}

interface GateTestsRun extends Omit<CommandRun, "result"> {
  code: number;
  failures: JunitFailure[];
  stderr: string;
  stdout: string;
}

const DEFAULT_TIMEOUTS: MeasureTimeouts = {
  biomeMs: 90_000,
  dupesMs: 60_000,
  gateTestsMs: 120_000,
  installMs: 120_000,
  namingMs: 90_000,
};

const ZERO_EXIT = 0;
const SINGLE_WORKER = 1;
const GATE_TEST_WORKERS = 4;
const MAX_LINE_LENGTH = 240;
const WHITESPACE = /\s+/gu;
const LINE_BREAK = /\r?\n/u;
const COMMAND_ECHO = /^\$\s+/u;
const BIOME_SUPPRESSION_EXT = /\.(?:tsx?|jsx?|mjs|cjs|css|jsonc?)$/u;
const SWIFT_EXT = /\.swift$/u;
const DOC_OR_RULE =
  /^(?:AGENTS\.md|CONTRIBUTING\.md|SECURITY\.md|\.claude\/rules\/|docs\/)/u;
const WHAT_LEAVES_PATH =
  /^(?:apps\/(?:server|voice-server|push-relay|web-relay|design)\/|packages\/|scripts\/|tools\/|SECURITY\.md$)/u;
const DESIGN_SYSTEM_PATH =
  /^(?:apps\/ios\/Life\/DesignSystem\/|apps\/design\/|docs\/design\/)/u;
const BASELINE_PATH = /^(?:scripts\/gates\/|.*baseline)/u;
const VOICE_PATH =
  /^(?:apps\/(?:voice-server|push-relay)|packages\/voice-db)\//u;
const SERVER_OR_PROMPTS =
  /^(?:apps\/(?:server|voice-server|push-relay|web-relay)\/|packages\/|prompts\/|patches\/|package\.json$|bun\.lock$|tsconfig\.json$|bunfig\.toml$)/u;
const WIRE_SERVER_PATH =
  /^apps\/server\/src\/(?:wire|host\/http|host\/settings)\//u;
const SCRIPT_PATH = /^(?:scripts\/|tools\/|\.githooks\/)/u;
const GATE_TEST_TIMEOUT_MS = "30000";
const JUNIT_SUITE =
  /<testsuite\b[^>]*\bname="(?<name>[^"]+)"[^>]*>[\s\S]*?<\/testsuite>/gu;
const JUNIT_FAILURE =
  /<testcase\b[^>]*\bname="(?<caseName>[^"]+)"[^>]*>[\s\S]*?<(?:failure|error)\b(?<attrs>[^>]*)>(?<body>[\s\S]*?)<\/(?:failure|error)>/gu;
const JUNIT_MESSAGE_ATTR = /\bmessage="(?<msg>[^"]*)"/u;
const XML_ENTITY = /&(?:amp|lt|gt|quot|apos|#10|#13|#39|#x27);/gu;
const XML_ENTITIES: Record<string, string> = {
  "&#10;": "\n",
  "&#13;": "\r",
  "&#39;": "'",
  "&#x27;": "'",
  "&amp;": "&",
  "&apos;": "'",
  "&gt;": ">",
  "&lt;": "<",
  "&quot;": '"',
};

const SCRIPT_STATIC_GATES = [
  "./scripts/gates/script-folders.test.ts",
  "./scripts/gates/script-helpers.test.ts",
  "./scripts/gates/imports.test.ts",
  "./scripts/gates/real-time-in-tests.test.ts",
  "./scripts/gates/test-spawns.test.ts",
  "./scripts/gates/retiring.test.ts",
  "./scripts/gates/exemptions.test.ts",
  "./scripts/gates/line-caps.test.ts",
];

const DESIGN_GATE_TESTS = DESIGN_TESTS.filter((path: string): boolean =>
  path.endsWith(".test.ts")
);

const isPresent = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const isProcessTimedOutOf = (
  rawCode: unknown,
  wallMs: number,
  timeoutMs: number
): boolean =>
  typeof rawCode !== "number" || (rawCode !== ZERO_EXIT && wallMs >= timeoutMs);

const decodeXmlOf = (text: string): string =>
  text.replace(
    XML_ENTITY,
    (entity: string): string => XML_ENTITIES[entity] ?? entity
  );

const clipLineOf = (line: string): string => {
  const flat = line.replace(WHITESPACE, " ").trim();
  return flat.length > MAX_LINE_LENGTH
    ? `${sliceWellFormedOf(flat, MAX_LINE_LENGTH - 1)}…`
    : flat;
};

const summarizeJsonItemOf = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? summarizeJsonItemOf(value[0]) : "";
  }
  if (value !== null && typeof value === "object") {
    const [firstKey = "", firstVal] = Object.entries(value)[0] ?? [];
    if (!firstKey) {
      return "";
    }
    const nested = summarizeJsonItemOf(firstVal);
    return nested ? `${firstKey}: ${nested}` : firstKey;
  }
  return String(value);
};

/** First meaningful diagnostic line from a check's output; summarizes structured JSON (such as `life-naming.py`). */
const firstFailureLineOf = (stdout: string, stderr: string): string => {
  const trimmedOut = stdout.trim();
  if (trimmedOut.startsWith("{")) {
    try {
      const summary = summarizeJsonItemOf(JSON.parse(trimmedOut));
      if (summary.length > 0) {
        return clipLineOf(summary);
      }
    } catch {
      // Fall through to plain line scanning.
    }
  }
  for (const stream of [stderr, stdout]) {
    const found = stream
      .split(LINE_BREAK)
      .map((raw: string): string => raw.trim())
      .find(
        (line: string): boolean => line.length > 0 && !COMMAND_ECHO.test(line)
      );
    if (found !== undefined) {
      return clipLineOf(found);
    }
  }
  return "command exited non-zero without output";
};

const timeoutOutcomeOf = (
  timeoutMs: number,
  wallMs: number
): CheckMeasurement => ({
  firstFailureLine: `timed out after ${timeoutMs}ms`,
  result: "timeout",
  wallMs: Math.round(wallMs),
});

/** Classifies a check outcome given its result at the landed commit and (when failed) at the base commit. Pure. */
const classifyCheckOutcomeOf = (input: {
  firstFailureLine?: string;
  hasParent: boolean;
  isFailedAtSha: boolean;
  isParentPassed?: boolean;
  isTimedOut?: boolean;
  wallMs: number;
}): CheckMeasurement => {
  if (input.isTimedOut === true) {
    return {
      firstFailureLine: input.firstFailureLine ?? "timed out",
      result: "timeout",
      wallMs: Math.round(input.wallMs),
    };
  }
  if (!input.isFailedAtSha) {
    return { result: "pass", wallMs: Math.round(input.wallMs) };
  }
  const origin: FailureOrigin =
    !input.hasParent || input.isParentPassed === true ? "new" : "inherited";
  return {
    firstFailureLine: input.firstFailureLine ?? "failed without diagnostic",
    origin,
    result: "fail",
    wallMs: Math.round(input.wallMs),
  };
};

const addAll = (target: Set<string>, items: readonly string[]): void => {
  for (const item of items) {
    target.add(item);
  }
};

const addDocGatesFor = (selected: Set<string>, file: string): void => {
  selected.add("./scripts/gates/instructions-paths.test.ts");
  if (file === "docs/prompts.md") {
    selected.add("./scripts/gen/prompts-doc.test.ts");
  } else if (
    file === "docs/tasks.md" ||
    file === ".claude/rules/acts-and-sends.md"
  ) {
    selected.add("./scripts/gates/write-list-doc.test.ts");
  } else if (file === "docs/health/map.json") {
    selected.add("./scripts/gates/health-map.test.ts");
  }
};

const addGatesForPath = (selected: Set<string>, file: string): void => {
  addAll(selected, NON_IMPORT_EDGES[file] ?? []);
  if (BIOME_SUPPRESSION_EXT.test(file)) {
    selected.add("./scripts/gates/biome-suppressions.test.ts");
  }
  if (SWIFT_EXT.test(file)) {
    selected.add("./scripts/gates/swift-suppressions.test.ts");
  }
  if (WHAT_LEAVES_PATH.test(file)) {
    selected.add("./scripts/gates/what-leaves.test.ts");
  }
  if (SERVER_OR_PROMPTS.test(file)) {
    addAll(selected, PRODUCTION_STATIC_TESTS);
    if (VOICE_PATH.test(file)) {
      selected.add("./scripts/gates/voice-zones.test.ts");
      selected.add("./scripts/gates/voice-query-plans.test.ts");
    }
    if (WIRE_SERVER_PATH.test(file)) {
      addAll(selected, WIRE_STATIC_TESTS);
    }
  }
  if (SWIFT_DIR.test(file) || isSwiftWire(file)) {
    addAll(selected, WIRE_STATIC_TESTS);
    addAll(selected, DESIGN_GATE_TESTS);
    if (SWIFT_DIR.test(file)) {
      selected.add("./scripts/gates/phone-views-render.test.ts");
      selected.add("./scripts/gates/swift-enums.test.ts");
    }
  }
  if (isDesignFile(file) || DESIGN_SYSTEM_PATH.test(file)) {
    addAll(selected, DESIGN_GATE_TESTS);
    selected.add("./scripts/gates/design-system.test.ts");
  }
  if (SCRIPT_PATH.test(file)) {
    addAll(selected, SCRIPT_STATIC_GATES);
    if (BASELINE_PATH.test(file)) {
      selected.add("./scripts/gates/baselines.test.ts");
    }
  }
  if (DOC_OR_RULE.test(file)) {
    addDocGatesFor(selected, file);
  }
};

/**
 * Selects the repo gate tests that read `changed`. Builds on `check-scope.ts`'s `PRODUCTION_STATIC_TESTS`,
 * `WIRE_STATIC_TESTS`, `DESIGN_TESTS` and `NON_IMPORT_EDGES`, plus suppression and outbound-host gates outside
 * `static-tests.json`, excluding full app suites so every landing runs only fast static gates. Pure.
 */
const selectGateTestPathsOf = (changed: readonly string[]): string[] => {
  const selected = new Set<string>();
  for (const file of changed) {
    addGatesForPath(selected, file);
  }
  return [...selected].toSorted((a: string, b: string): number =>
    a.localeCompare(b)
  );
};

const firstSuiteFailureOf = (
  file: string,
  suiteXml: string
): string | undefined => {
  const [first] = [...suiteXml.matchAll(JUNIT_FAILURE)];
  if (first === undefined) {
    return undefined;
  }
  const caseName = decodeXmlOf(first.groups?.caseName ?? "").trim();
  const rawMsg = decodeXmlOf(
    JUNIT_MESSAGE_ATTR.exec(first.groups?.attrs ?? "")?.groups?.msg ?? ""
  ).trim();
  const bodyLine =
    decodeXmlOf(first.groups?.body ?? "")
      .split(LINE_BREAK)
      .map((line: string): string => line.trim())
      .find((line: string): boolean => line.length > 0) ?? "";
  const detail = rawMsg || bodyLine || caseName || "test failed";
  const prefix = caseName && !detail.includes(caseName) ? `${caseName}: ` : "";
  return clipLineOf(`${file}: ${prefix}${detail}`);
};

/** Parses Bun JUnit XML into failing test files with their first failing line. Pure. */
const parseJunitFailures = (xml: string): JunitFailure[] => {
  const byFile = new Map<string, string>();
  const suites = [...xml.matchAll(JUNIT_SUITE)];
  for (const suite of suites) {
    const file = decodeXmlOf(suite.groups?.name ?? "").trim();
    const line =
      file && !byFile.has(file)
        ? firstSuiteFailureOf(file, suite[0])
        : undefined;
    if (line !== undefined) {
      byFile.set(file, line);
    }
  }
  return [...byFile.entries()].map(
    ([file, line]: [string, string]): JunitFailure => ({ file, line })
  );
};

const checkEnvOf = (worktree: string): Record<string, string | undefined> => {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(Bun.env)) {
    if (
      !key.startsWith("LIFE_CHECK_") &&
      key !== "HEAVY_HELD" &&
      key !== "HEAVY_LANE" &&
      key !== "LIFE_PUBLICATION_RECORD"
    ) {
      env[key] = value;
    }
  }
  env.LIFE_CODE_DIR = worktree;
  return env;
};

const runCommandInWorktree = (
  worktree: string,
  command: string[],
  now: () => number,
  timeoutMs: number
): CommandRun => {
  const started = now();
  const result = execSyncResult(command, {
    cwd: worktree,
    env: checkEnvOf(worktree),
    timeout: timeoutMs,
  });
  const wallMs = now() - started;
  const rawCode: unknown = result.killed === undefined ? result.code : null;
  const isTimedOut = isProcessTimedOutOf(rawCode, wallMs, timeoutMs);
  return { isTimedOut, result, timeoutMs, wallMs };
};

const existingPathsIn = async (
  worktree: string,
  paths: readonly string[]
): Promise<string[]> =>
  (
    await mapPool(
      [...paths],
      SINGLE_WORKER,
      async (path: string): Promise<string | undefined> =>
        (await isPresent(join(worktree, path))) ? path : undefined
    )
  ).filter((path: string | undefined): path is string => path !== undefined);

const runGateTestsAt = async (
  worktree: string,
  doorDir: string,
  testPaths: readonly string[],
  now: () => number,
  timeoutMs: number,
  isIsolated = false
): Promise<GateTestsRun> => {
  const present = await existingPathsIn(worktree, testPaths);
  if (present.length === 0) {
    return {
      code: 0,
      failures: [],
      isTimedOut: false,
      stderr: "",
      stdout: "",
      timeoutMs,
      wallMs: 0,
    };
  }
  const junitPath = join(doorDir, `gate-tests-${crypto.randomUUID()}.xml`);
  const preload = (await isPresent(
    join(worktree, "scripts/gates/note-test-file.ts")
  ))
    ? ["--preload", "./scripts/gates/note-test-file.ts"]
    : [];
  const cmd = [
    "bun",
    "test",
    isIsolated ? "--isolate" : `--parallel=${GATE_TEST_WORKERS}`,
    "--timeout",
    GATE_TEST_TIMEOUT_MS,
    "--reporter=junit",
    `--reporter-outfile=${junitPath}`,
    ...preload,
    ...present,
  ];
  const { isTimedOut, result, wallMs } = runCommandInWorktree(
    worktree,
    cmd,
    now,
    timeoutMs
  );
  const xml = (await isPresent(junitPath))
    ? await readFile(junitPath, "utf8")
    : "";
  await rm(junitPath, { force: true });
  return {
    code: result.code,
    failures: xml ? parseJunitFailures(xml) : [],
    isTimedOut,
    stderr: result.stderr,
    stdout: result.stdout,
    timeoutMs,
    wallMs,
  };
};

const recheckFailingTestFiles = async (
  worktree: string,
  doorDir: string,
  gateTestsAtSha: GateTestsRun,
  now: () => number
): Promise<CheckMeasurement> => {
  const perFile = await mapPool(
    gateTestsAtSha.failures,
    SINGLE_WORKER,
    async (
      failure: JunitFailure
    ): Promise<{
      failure: JunitFailure;
      isParentPassed: boolean;
      isTimedOut: boolean;
    }> => {
      const rel = failure.file.startsWith("./")
        ? failure.file
        : `./${failure.file}`;
      const run = await runGateTestsAt(
        worktree,
        doorDir,
        [rel],
        now,
        gateTestsAtSha.timeoutMs,
        true
      );
      return {
        failure,
        isParentPassed: run.code === ZERO_EXIT && !run.isTimedOut,
        isTimedOut: run.isTimedOut,
      };
    }
  );
  if (perFile.some((entry): boolean => entry.isTimedOut)) {
    return timeoutOutcomeOf(gateTestsAtSha.timeoutMs, gateTestsAtSha.wallMs);
  }
  const firstNew = perFile.find((entry): boolean => entry.isParentPassed);
  return classifyCheckOutcomeOf({
    firstFailureLine:
      firstNew?.failure.line ?? gateTestsAtSha.failures[0]?.line,
    hasParent: true,
    isFailedAtSha: true,
    isParentPassed: firstNew !== undefined,
    wallMs: gateTestsAtSha.wallMs,
  });
};

const recheckGateTestsAtParent = async (
  worktree: string,
  doorDir: string,
  selectedGateTests: readonly string[],
  gateTestsAtSha: GateTestsRun,
  now: () => number
): Promise<CheckMeasurement> => {
  if (gateTestsAtSha.failures.length > 0) {
    return await recheckFailingTestFiles(
      worktree,
      doorDir,
      gateTestsAtSha,
      now
    );
  }
  const parentRun = await runGateTestsAt(
    worktree,
    doorDir,
    selectedGateTests,
    now,
    gateTestsAtSha.timeoutMs
  );
  if (parentRun.isTimedOut) {
    return timeoutOutcomeOf(gateTestsAtSha.timeoutMs, gateTestsAtSha.wallMs);
  }
  return classifyCheckOutcomeOf({
    firstFailureLine: firstFailureLineOf(
      gateTestsAtSha.stdout,
      gateTestsAtSha.stderr
    ),
    hasParent: true,
    isFailedAtSha: true,
    isParentPassed: parentRun.code === ZERO_EXIT,
    wallMs: gateTestsAtSha.wallMs,
  });
};

export type {
  CheckMeasurement,
  CheckName,
  CommandResult,
  CommandRun,
  FailureOrigin,
  GateTestsRun,
  MeasureTimeouts,
};
export {
  checkEnvOf,
  classifyCheckOutcomeOf,
  clipLineOf,
  DEFAULT_TIMEOUTS,
  existingPathsIn,
  firstFailureLineOf,
  isPresent,
  isProcessTimedOutOf,
  parseJunitFailures,
  recheckGateTestsAtParent,
  runCommandInWorktree,
  runGateTestsAt,
  selectGateTestPathsOf,
  timeoutOutcomeOf,
};
