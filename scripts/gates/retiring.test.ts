import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import type { RetiringEntry } from "./retiring";
import {
  checkRetiring,
  checkRetiringMerge,
  parseRetiringList,
  patternOf,
  readRetiringList,
  runGitGrep,
} from "./retiring";

// Regression case: epic-guards-retiring-ratchet
test("retiring.json counts match max in the working tree", () => {
  expect(checkRetiring(readRetiringList())).toEqual([]);
});

test("checkRetiring requires exact equality and fails on rise, drop, or grep error", () => {
  const entry = {
    args: ["oldHelper", "apps/server/src"],
    due: "2026-12-31",
    issue: 2881,
    max: 2,
    until: "#2881 closes",
  };
  expect(checkRetiring([entry], () => ({ matches: ["a:1", "b:2"] }))).toEqual(
    []
  );
  expect(checkRetiring([entry], () => ({ matches: ["a:1"] }))[0]).toContain(
    "lower max to 1 in scripts/gates/retiring.json"
  );
  expect(
    checkRetiring([{ ...entry, max: 0 }], () => ({ matches: [] }))
  ).toEqual([]);
  expect(
    checkRetiring([{ ...entry, max: 0 }], () => ({ matches: ["a:1"] }))
  ).toEqual([
    "new use of something #2881 retires: oldHelper rose to 1 (max 0)",
  ]);
  expect(
    checkRetiring([entry], () => ({ matches: ["a:1", "b:2", "c:3"] }))
  ).toEqual([
    "new use of something #2881 retires: oldHelper rose to 3 (max 2)",
  ]);
  expect(
    checkRetiring([entry], () => ({
      error: "git grep failed (exit 2)",
      matches: [],
    }))[0]
  ).toContain("git grep errored");
});

test("parseRetiringList validates entry shape loudly", () => {
  expect(() => parseRetiringList("{}")).toThrow("expected a JSON array");
  expect(
    parseRetiringList(
      JSON.stringify([
        { args: ["x"], due: "2026-12-31", max: 0, until: "done" },
      ])
    )
  ).toHaveLength(1);
  expect(() =>
    parseRetiringList(JSON.stringify([{ args: ["x"], issue: "2881", max: 1 }]))
  ).toThrow("issue must be a positive integer");
  expect(() =>
    parseRetiringList(JSON.stringify([{ args: [1], issue: 2881, max: 1 }]))
  ).toThrow("args must be a non-empty string array");
  expect(() =>
    parseRetiringList(JSON.stringify([{ args: ["x"], issue: 2881, max: -1 }]))
  ).toThrow("max must be a non-negative integer");
});

test("runGitGrep counts only git-tracked files", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-retiring-test-"));
  try {
    Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
    writeFileSync(join(dir, "tracked.ts"), "const x = oldSymbol;\n");
    writeFileSync(join(dir, "scratch.ts"), "const y = oldSymbol;\n");
    Bun.spawnSync(["git", "add", "tracked.ts"], { cwd: dir });
    const res = runGitGrep(["oldSymbol", "."], { cwd: dir });
    expect(res.error).toBeUndefined();
    expect(res.matches).toEqual(["tracked.ts:1:const x = oldSymbol;"]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

// Compatibility inventory (`repo.simplicity.compatibility-inventory`): every legacy or compatibility identifier in
// production code (TypeScript and Swift; comments, tests and fixtures aside) is matched by a dated entry here, or is
// in NOT_COMPAT with why. Shrink-only.
const COMPAT_ID =
  /\b\w*(?:[Ll]egacy|LEGACY|[Cc]ompat|COMPAT)\w*\b|\b(?:old|Old)[A-Z]\w*\b|\bpre-?v\d\w*/g;
const NOT_PRODUCTION =
  /\.test\.tsx?$|Tests?\/|test-data\/|test-support\/|testing\.ts$|^apps\/design\//;
const COMMENT = /\/\*[\s\S]*?\*\/|(?<![:"'`\w])\/\/.*$/gm;

const NOT_COMPAT: Record<string, string> = {
  compat:
    "pi's model option name (`model.compat.openRouterRouting`), a third party's API field",
  compatibilityAdvisory:
    "T3's provider field (`ServerProvider.compatibilityAdvisory`), read for its update rule",
  compatibleWith: "SwiftUI's font API",
  oldDeviceUnavailable:
    "AVAudioSession.RouteChangeReason.oldDeviceUnavailable, Apple's AVFAudio API",
  oldGuessesIn: "people guesses older than a cutoff: age, not a legacy path",
  oldHashes: "a deletion's before-hashes in its preview digest",
  oldId: "an imported recording's id from its source app",
  oldIds: "a day's previous rows, replaced in the same write",
  oldValue: "Swift's didSet parameter",
};

/** Each `id file` hit in `files` not matched by an entry or NOT_COMPAT. Pure over `read`. */
function compatHitsOf(
  files: string[],
  read: (file: string) => string,
  entries: RetiringEntry[]
) {
  const covers = (entry: RetiringEntry, id: string, file: string) => {
    const specs = entry.args.slice(
      entry.args.indexOf(patternOf(entry.args)) + 1
    );
    const inSpec = specs
      .filter((s) => !s.startsWith(":"))
      .some(
        (s) => file === s || file.startsWith(s.endsWith("/") ? s : `${s}/`)
      );
    return inSpec && new RegExp(patternOf(entry.args)).test(id);
  };
  return files
    .filter((f) => !NOT_PRODUCTION.test(f))
    .flatMap((file) =>
      [...new Set(read(file).replace(COMMENT, "").match(COMPAT_ID))]
        .filter((id) => !(id in NOT_COMPAT))
        .filter((id) => !entries.some((e) => covers(e, id, file)))
        .map((id) => `${id} ${file}`)
    );
}

test("compat scan: an unlisted legacy identifier fails; a listed or reasoned one passes", () => {
  // regression case: compat-scan-unlisted-legacy-fails
  const entry = {
    args: ["\\breadLegacyFoo\\b", "apps/x"],
    due: "2026-12-24",
    issue: 2872,
    max: 1,
    until: "#2872 closes",
  };
  const read = () =>
    "function readLegacyFoo() {}\nconst oldValue = 1; // legacyComment\n";
  expect(compatHitsOf(["apps/x/a.ts"], read, [])).toEqual([
    "readLegacyFoo apps/x/a.ts",
  ]);
  expect(compatHitsOf(["apps/x/a.ts"], read, [entry])).toEqual([]);
  expect(compatHitsOf(["apps/y/a.ts"], read, [entry])).toEqual([
    "readLegacyFoo apps/y/a.ts",
  ]);
  expect(compatHitsOf(["apps/x/a.test.ts"], read, [])).toEqual([]);
});

test("checkRetiringMerge lists past-due rows while keeping parse, removal and rising uses blocking", () => {
  const mk = (max: number, due = "2026-12-24") =>
    JSON.stringify([
      {
        args: ["oldHelper", "apps/server/src"],
        due,
        issue: 2881,
        max,
        until: "#2881 closes",
      },
    ]);
  const oneHit = () => ({ matches: ["a:1"] });
  // Existing past-due entry becomes listed, not blocking.
  const pastDue = checkRetiringMerge(() => mk(1), oneHit, "2026-12-25");
  expect(pastDue.errors).toEqual([]);
  expect(pastDue.listed).toEqual([
    "scripts/gates/retiring.json: #2881 oldHelper is past due (2026-12-24) with 1 uses left",
  ]);
  // New past-due entry against base stays blocking.
  const newPastDue = checkRetiringMerge(
    (side) => (side === "base" ? "[]" : mk(1)),
    oneHit,
    "2026-12-25"
  );
  expect(newPastDue.errors).toEqual([
    "scripts/gates/retiring.json: #2881 oldHelper is past due (2026-12-24) with 1 uses left",
  ]);
  expect(newPastDue.listed).toEqual([]);
  // Removing a zeroed row is allowed without an open-issue check.
  expect(
    checkRetiringMerge(
      (side) => (side === "base" ? mk(0) : "[]"),
      () => ({ matches: [] }),
      "2026-12-20"
    ).errors
  ).toEqual([]);
  // Parse error, removed active entry and rising use all stay blocking.
  expect(
    checkRetiringMerge(
      (side) => (side === "base" ? mk(1) : "{bad"),
      oneHit,
      "2026-12-20"
    ).errors.length
  ).toBeGreaterThan(0);
  expect(
    checkRetiringMerge(
      (side) => (side === "base" ? mk(1) : "[]"),
      () => ({ matches: [] }),
      "2026-12-20"
    ).errors[0]
  ).toContain("removed entry");
  expect(
    checkRetiringMerge(
      () => mk(1),
      () => ({ matches: ["a:1", "b:2"] }),
      "2026-12-20"
    ).errors[0]
  ).toContain("rose to 2");
});

test("compat scan: every legacy path in production code has its dated entry", () => {
  const files = repoFiles(
    LIFE_CODE_DIR,
    ["apps", "packages"],
    [".ts", ".tsx", ".swift"]
  );
  const read = (f: string) => readFileSync(join(LIFE_CODE_DIR, f), "utf8");
  // This exact string is a stored identity, not a compatibility branch. A rename breaks replay on upgrade.
  const sink = "apps/ios/Kit/Sources/SourceStore/PageSink.swift";
  const identity = 'static let unnamedOmiEvidence = "omi-ring-legacy"';
  expect(read(sink)).toContain(identity);
  const code = (file: string) =>
    file === sink ? read(file).replace(identity, "") : read(file);
  expect(compatHitsOf(files, code, readRetiringList())).toEqual([]);
});
