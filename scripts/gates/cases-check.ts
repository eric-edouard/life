// Fails if a regression case (docs/operations.md, "Regression cases") in his data repo is malformed, cites no audit
// file, or is held by a test that is gone or no longer names it (`bun run check`). Paths in a case are his data
// repo's, but a test's is this repo's. Skips when his data is absent (CI, other machines).
import { existsSync, readFileSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";

import { readJson } from "@life/server/src/core/files";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import { hasSwiftCaseMarker } from "./swift-case-marker";

const Case = z
  .object({
    audit: z.string(),
    check: z.string().min(1).nullable(),
    class: z
      .array(z.enum(["C", "H", "E", "O", "T", "R", "J", "F", "N", "P"]))
      .min(1),
    evidence: z.record(z.string(), z.string()),
    expected: z.string().min(1),
    mustNot: z.string().min(1),
    status: z.enum(["pending", "test", "facts", "scenario"]),
    why: z.string().min(1),
  })
  .strict();

const SERVER_TESTS_DIR = "apps/server/src/";
const KIT_TESTS = "apps/ios/Kit/Tests/";
const LIFE_WIRE_TESTS = "apps/ios/LifeWire/Tests/";
const MAC_TESTS = "apps/mac/Tests/";
const VOICE_QUIET_TESTS = "apps/voice-quiet/Tests/";
const SWIFT_TEST_DIRS = [
  KIT_TESTS,
  LIFE_WIRE_TESTS,
  MAC_TESTS,
  VOICE_QUIET_TESTS,
] as const;
const ELIGIBLE_TEST_ROOTS = [
  "apps/server/src",
  "apps/ios/Kit/Tests",
  "apps/ios/LifeWire/Tests",
  "apps/mac/Tests",
  "apps/voice-quiet/Tests",
] as const;
const FORMER_QUIET_PATH = /^apps\/mac-(?=quiet\/)/u;
const MAIN = "refs/remotes/origin/main";
const GIT_TIMEOUT_MS = 10_000;

/** A file's text, or null when the path is no file. */
const textOf = (path: string): string | null =>
  statSync(path, { throwIfNoEntry: false })?.isFile() === true
    ? readFileSync(path, "utf8")
    : null;

const normalizeCheckPath = (check: string | null): string | null =>
  check === null
    ? null
    : check
        .replace("apps/voice/apps/", "apps/")
        .replace(FORMER_QUIET_PATH, "apps/voice-");

const isServerTestPath = (check: string | null): boolean =>
  check !== null &&
  !check.split("/").includes("..") &&
  check.startsWith(SERVER_TESTS_DIR);

const isSwiftTestPath = (check: string | null): boolean =>
  check !== null &&
  !check.split("/").includes("..") &&
  SWIFT_TEST_DIRS.some((dir) => check.startsWith(dir));

/** A renamed Swift test must still identify its regression in the same test target. */
const hasMovedSwiftCase = (check: string, id: string): boolean => {
  const dir = dirname(check);
  if (!(check.endsWith(".swift") && existsSync(dir))) {
    return false;
  }
  const tests = new Bun.Glob("*Tests.swift").scanSync({ cwd: dir });
  return [...tests].some((name) =>
    hasSwiftCaseMarker(textOf(join(dir, name)) ?? "", id)
  );
};

interface GitResult {
  ok: boolean;
  stdout: string;
}

const gitCheckedIn = (repoRoot: string, args: string[]): GitResult => {
  const res = execSyncResult(["git", ...args], {
    cwd: repoRoot,
    timeout: GIT_TIMEOUT_MS,
  });
  return { ok: res.code === 0 && !res.killed, stdout: res.stdout };
};

type GitRunner = (args: string[]) => GitResult;

const isHeldOnMain = (
  runGit: GitRunner,
  check: string,
  id: string
): boolean => {
  const pathCheck = runGit(["ls-tree", "--name-only", MAIN, "--", check]);
  if (!pathCheck.ok) {
    return false;
  }
  const existsOnMain = pathCheck.stdout.trim() !== "";
  if (existsOnMain) {
    const direct = runGit(["show", `${MAIN}:${check}`]);
    if (!direct.ok) {
      return false;
    }
    if (direct.stdout.includes(id)) {
      return true;
    }
  }
  if (isServerTestPath(check)) {
    const grep = runGit([
      "grep",
      "-F",
      "--name-only",
      id,
      MAIN,
      "--",
      "apps/server/src/*.test.ts",
      "apps/server/src/**/*.test.ts",
    ]);
    return grep.ok && grep.stdout.trim() !== "";
  }
  if (!isSwiftTestPath(check) || existsOnMain || !check.endsWith(".swift")) {
    return false;
  }
  const dir = dirname(check);
  const listed = runGit(["ls-tree", "--name-only", MAIN, `${dir}/`]);
  if (!listed.ok) {
    return false;
  }
  return listed.stdout
    .split("\n")
    .filter((entry) => entry.endsWith("Tests.swift"))
    .some((entry) => {
      const shown = runGit(["show", `${MAIN}:${entry}`]);
      return shown.ok && hasSwiftCaseMarker(shown.stdout, id);
    });
};

const isNeverInHeadHistory = (runGit: GitRunner, id: string): boolean => {
  const log = runGit([
    "log",
    "-1",
    "--format=%H",
    `-S${id}`,
    "HEAD",
    "--",
    ...ELIGIBLE_TEST_ROOTS,
  ]);
  return log.ok && log.stdout.trim() === "";
};

/**
 * Says when main's copy of the case's test already names it: this checkout lacks that commit (a promotion snapshot
 * cut before the case went live), and that commit is the fix, not new work.
 */
const heldOnMainHintOf = (
  repoRoot: string,
  check: string,
  id: string
): string => {
  const direct = gitCheckedIn(repoRoot, ["show", `${MAIN}:${check}`]);
  if (!(direct.ok && direct.stdout.includes(id))) {
    return "";
  }
  const log = gitCheckedIn(repoRoot, [
    "log",
    "-1",
    "--format=%H",
    `-S${id}`,
    MAIN,
    "--",
    check,
  ]);
  const commit = log.ok ? log.stdout.trim() : "";
  return `; main already names it there${commit === "" ? "" : ` since ${commit}`}: this checkout lacks that commit`;
};

const checkVoiceCases = (repoRoot: string): void => {
  // Synthetic voice cases are code-owned, so CI protects them even without the owner's data repo.
  const voiceCases = z
    .record(z.string().min(1), z.string().min(1))
    .parse(
      JSON.parse(
        readFileSync(
          join(repoRoot, "apps/voice-server/fixtures/regression-cases.json"),
          "utf8"
        )
      )
    );
  for (const [id, file] of Object.entries(voiceCases)) {
    const path = join(repoRoot, file);
    if (
      !(
        file.endsWith(".test.ts") &&
        existsSync(path) &&
        readFileSync(path, "utf8").includes(id)
      )
    ) {
      throw new Error(`voice regression case ${id} has no test: ${file}`);
    }
  }
};

interface CheckCasesOptions {
  isPromotion: boolean;
  ownerDataDir: string;
  repoRoot: string;
  runGit?: GitRunner;
}

interface CheckCasesResult {
  deferred: string[];
  problems: string[];
  skipped: boolean;
}

const checkOwnerCases = async ({
  isPromotion,
  ownerDataDir,
  repoRoot,
  runGit = (args: string[]): GitResult => gitCheckedIn(repoRoot, args),
}: CheckCasesOptions): Promise<CheckCasesResult> => {
  const casesDir = join(ownerDataDir, "docs/evals/cases");
  if (!existsSync(casesDir)) {
    return { deferred: [], problems: [], skipped: true };
  }

  /** Every server test's text, read once and only when a case's own test path no longer holds it. */
  let serverTests: string[] | undefined;
  const serverTestsOf = (): string[] => {
    serverTests ??= [
      ...new Bun.Glob("apps/server/src/**/*.test.ts").scanSync(repoRoot),
    ].map((f) => readFileSync(join(repoRoot, f), "utf8"));
    return serverTests;
  };

  let completeHistory: boolean | undefined;
  const isCompleteHistory = (): boolean => {
    if (completeHistory === undefined) {
      const shallow = runGit(["rev-parse", "--is-shallow-repository"]);
      completeHistory = shallow.ok && shallow.stdout.trim() === "false";
    }
    return completeHistory;
  };

  // Defer only during promotion on complete history when main holds the case under eligible rules and HEAD never did.
  const canDeferPostSnapshot = (check: string | null, id: string): boolean => {
    if (
      !(
        isPromotion &&
        check !== null &&
        (isServerTestPath(check) || isSwiftTestPath(check))
      )
    ) {
      return false;
    }
    if (!isCompleteHistory()) {
      return false;
    }
    return isHeldOnMain(runGit, check, id) && isNeverInHeadHistory(runGit, id);
  };

  const deferred: string[] = [];
  const problems = (await readdir(casesDir))
    .filter((f) => f.endsWith(".json"))
    .flatMap((file) => {
      const json = readJson<unknown>(join(casesDir, file));
      if (json === undefined) {
        return [`${file}: not JSON`];
      }
      const parsed = Case.safeParse(json);
      if (!parsed.success) {
        return [`${file}: ${z.prettifyError(parsed.error)}`];
      }
      const c = parsed.data;
      // The check runs the server's, the phone Kit's and the Mac app's tests, so a test that holds a case lives there and names it; a
      // moved server test still holds it.
      const id = file.slice(0, -5);
      // Stored case records keep their original test paths; resolve the structural move without rewriting his data.
      const check = normalizeCheckPath(c.check);
      const path = join(repoRoot, check ?? "");
      const source = textOf(path);
      const named = source?.includes(id) === true;
      const isHeld =
        (isServerTestPath(check) &&
          (named || serverTestsOf().some((t) => t.includes(id)))) ||
        (isSwiftTestPath(check) &&
          (named || (source === null && hasMovedSwiftCase(path, id))));
      let testProblem = "";
      if (c.status === "test" && !isHeld) {
        if (canDeferPostSnapshot(check, id)) {
          deferred.push(file);
        } else {
          testProblem = `its test ${c.check} is not in ${SERVER_TESTS_DIR}, ${KIT_TESTS}, ${LIFE_WIRE_TESTS}, ${MAC_TESTS} or ${VOICE_QUIET_TESTS}, or no test there names it${heldOnMainHintOf(repoRoot, check ?? "", id)}`;
        }
      }
      return [
        textOf(join(ownerDataDir, c.audit)) === null
          ? "its audit file is missing"
          : "",
        (c.check === null) === (c.status === "pending")
          ? ""
          : "check is null only while pending",
        testProblem,
        c.status === "facts" &&
        textOf(join(ownerDataDir, c.check ?? "")) === null
          ? `its facts ${c.check} are missing`
          : "",
      ].flatMap((p) => (p ? [`${file}: ${p}`] : []));
    });

  return { deferred, problems, skipped: false };
};

if (import.meta.main) {
  const repoRoot = join(import.meta.dir, "../..");
  checkVoiceCases(repoRoot);
  const result = await checkOwnerCases({
    isPromotion: Boolean(Bun.env.LIFE_PROMOTION_GROUPS?.trim()),
    ownerDataDir: OWNER_DATA_DIR,
    repoRoot,
  });
  if (result.skipped) {
    process.stdout.write(
      `cases: skipped, no ${join(OWNER_DATA_DIR, "docs/evals/cases")}\n`
    );
    process.exit(0);
  }
  for (const file of result.deferred) {
    process.stdout.write(
      `cases: deferred ${file} (added on main after this snapshot)\n`
    );
  }
  if (result.problems.length > 0) {
    process.stderr.write(`${result.problems.join("\n")}\n`);
    process.exit(1);
  }
}

export type { CheckCasesOptions, CheckCasesResult };
export { checkOwnerCases };
