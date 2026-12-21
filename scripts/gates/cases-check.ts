// Fails if a regression case (docs/operations.md, "Regression cases") in his data repo is malformed, cites no audit
// file, or is held by a test that is gone or no longer names it (`bun run check`). Paths in a case are his data
// repo's, but a test's is this repo's. Skips when his data is absent (CI, other machines).
import { existsSync, readFileSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { readJson } from "@life/server/src/core/files";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import { hasSwiftCaseMarker } from "./swift-case-marker";

// Synthetic voice cases are code-owned, so CI protects them even without the owner's data repo.
const voiceCases = z
  .record(z.string().min(1), z.string().min(1))
  .parse(
    JSON.parse(
      readFileSync(
        join(
          import.meta.dir,
          "../../apps/voice-server/fixtures/regression-cases.json"
        ),
        "utf8"
      )
    )
  );
for (const [id, file] of Object.entries(voiceCases)) {
  const path = join(import.meta.dir, "../..", file);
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

const CASES = join(OWNER_DATA_DIR, "docs/evals/cases");
if (!existsSync(CASES)) {
  console.log(`cases: skipped, no ${CASES}`);
  process.exit(0);
}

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

const KIT_TESTS = "apps/ios/Kit/Tests/";
const LIFE_WIRE_TESTS = "apps/ios/LifeWire/Tests/";
const MAC_TESTS = "apps/mac/Tests/";
const VOICE_QUIET_TESTS = "apps/voice-quiet/Tests/";
const FORMER_QUIET_PATH = /^apps\/mac-(?=quiet\/)/u;

/** A file's text, or null when the path is no file. */
const textOf = (path: string) =>
  statSync(path, { throwIfNoEntry: false })?.isFile() === true
    ? readFileSync(path, "utf8")
    : null;

/** Every server test's text, read once and only when a case's own test path no longer holds it. */
let serverTests: string[] | undefined;
const SERVER_TESTS = () => {
  serverTests ??= [
    ...new Bun.Glob("apps/server/src/**/*.test.ts").scanSync(
      join(import.meta.dir, "../..")
    ),
  ].map((f) => readFileSync(join(import.meta.dir, "../..", f), "utf8"));
  return serverTests;
};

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

const MAIN = "refs/remotes/origin/main";
const GIT_TIMEOUT_MS = 10_000;

/** Git's answer in this checkout, or "" when it fails or stalls: a hint never fails the check. */
const gitText = (args: string[]): string => {
  const res = execSyncResult(["git", ...args], {
    cwd: join(import.meta.dir, "../.."),
    timeout: GIT_TIMEOUT_MS,
  });
  return res.code === 0 ? res.stdout : "";
};

/**
 * Says when main's copy of the case's test already names it: this checkout lacks that commit (a promotion snapshot
 * cut before the case went live), and that commit is the fix, not new work.
 */
const heldOnMainOf = (check: string, id: string): string => {
  if (!gitText(["show", `${MAIN}:${check}`]).includes(id)) {
    return "";
  }
  const commit = gitText([
    "log",
    "-1",
    "--format=%H",
    `-S${id}`,
    MAIN,
    "--",
    check,
  ]).trim();
  return `; main already names it there${commit === "" ? "" : ` since ${commit}`}: this checkout lacks that commit`;
};

const problems = (await readdir(CASES))
  .filter((f) => f.endsWith(".json"))
  .flatMap((file) => {
    const json = readJson<unknown>(join(CASES, file));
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
    const check = c.check
      ?.replace("apps/voice/apps/", "apps/")
      .replace(FORMER_QUIET_PATH, "apps/voice-");
    const path = join(import.meta.dir, "../..", check ?? "");
    const source = textOf(path);
    const named = source?.includes(id) === true;
    const isHeld =
      (check?.startsWith("apps/server/src/") === true &&
        (named || SERVER_TESTS().some((t) => t.includes(id)))) ||
      ([KIT_TESTS, LIFE_WIRE_TESTS, MAC_TESTS, VOICE_QUIET_TESTS].some((dir) =>
        check?.startsWith(dir)
      ) &&
        (named ||
          (source === null &&
            !check?.split("/").includes("..") &&
            hasMovedSwiftCase(path, id))));
    return [
      textOf(join(OWNER_DATA_DIR, c.audit)) === null
        ? "its audit file is missing"
        : "",
      (c.check === null) === (c.status === "pending")
        ? ""
        : "check is null only while pending",
      c.status === "test" && !isHeld
        ? `its test ${c.check} is not in apps/server/src/, ${KIT_TESTS}, ${LIFE_WIRE_TESTS}, ${MAC_TESTS} or ${VOICE_QUIET_TESTS}, or no test there names it${heldOnMainOf(check ?? "", id)}`
        : "",
      c.status === "facts" &&
      textOf(join(OWNER_DATA_DIR, c.check ?? "")) === null
        ? `its facts ${c.check} are missing`
        : "",
    ].flatMap((p) => (p ? [`${file}: ${p}`] : []));
  });

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
