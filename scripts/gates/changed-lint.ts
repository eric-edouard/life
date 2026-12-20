// `bun run lint:changed`: the lint proof a builder cites before landing, in seconds. It lints only the files changed
// since the merge base with origin/main, judged as the promotion's gates judge them: `bun lint` with the suppressions
// file (a file one over its count fails), and SwiftLint per file and rule against the same file at the merge base. It
// never runs at the door: main admits on review (`scripts/doors/merge-pr.ts`); the repo-wide gates stay promotion's.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { execSyncResult } from "../shared/script-cli";
import { classOf } from "./finding-classes";
import type { GateFinding } from "./findings-baseline";
import { isSwiftTest } from "./swift-baseline";
import { ceilingFindingsOf } from "./swift-lint";
import { LINT_COMMAND, lintReportOf } from "./ts-static";

const TIMEOUT_MS = 120_000;
const TS_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const SWIFT_VERSION = "0.65.1";

const run = (command: string[], cwd?: string) =>
  execSyncResult(command, { cwd, timeout: TIMEOUT_MS });
const gitOut = (args: string[]): string => {
  const result = run(["git", ...args]);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
};

/** Per file and rule, how many more findings `head` has than `base`. Pure. */
export const risesOf = (
  base: GateFinding[],
  head: GateFinding[]
): { count: number; key: string; path: string }[] => {
  const countsOf = (findings: GateFinding[]) => {
    const counts = new Map<string, number>();
    for (const finding of findings) {
      const id = `${finding.path}\0${finding.key}`;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  };
  const before = countsOf(base);
  return [...countsOf(head)].flatMap(([id, count]) => {
    const rise = count - (before.get(id) ?? 0);
    const [path = "", key = ""] = id.split("\0");
    return rise > 0 ? [{ count: rise, key, path }] : [];
  });
};

const checkTypeScript = (files: string[]): boolean => {
  if (files.length === 0) {
    return true;
  }
  const lint = run([...LINT_COMMAND, ...files]);
  const { blocking, listed } = lintReportOf(lint.stdout);
  if (listed !== undefined) {
    process.stdout.write(`${listed}\n`);
  }
  if (lint.code === 0) {
    process.stdout.write(`bun lint: ${files.length} changed files clear\n`);
    return true;
  }
  process.stderr.write(
    `${[...blocking, lint.stderr.trim()].filter(Boolean).join("\n")}\n`
  );
  return false;
};

/** SwiftLint's findings for `files`, run from `cwd` with the config there, keyed as `swift-lint.ts` keys them. */
const swiftFindingsOf = (files: string[], cwd: string): GateFinding[] => {
  const result = run(
    [
      "swiftlint",
      "lint",
      "--quiet",
      "--no-cache",
      "--reporter",
      "json",
      ...files,
    ],
    cwd
  );
  if (![0, 2].includes(result.code)) {
    throw new Error(`swiftlint (${result.code}): ${result.stderr.trim()}`);
  }
  const rows = JSON.parse(result.stdout) as {
    file: string;
    line: number;
    reason: string;
    rule_id: string;
  }[];
  const findings = rows.map((row) => {
    const path = relative(cwd, row.file);
    const isSafety = ["force_try", "force_unwrapping"].includes(row.rule_id);
    return {
      key: isSafety
        ? `${isSwiftTest(path) ? "tests" : "production"}/${row.rule_id}`
        : row.rule_id,
      line: row.line,
      message: `${row.rule_id}: ${row.reason}`,
      path,
    };
  });
  return [...findings, ...ceilingFindingsOf(findings)];
};

const checkSwift = (files: string[], base: string): boolean => {
  if (files.length === 0) {
    return true;
  }
  if (run(["swiftlint", "version"]).stdout.trim() !== SWIFT_VERSION) {
    process.stdout.write(
      `listed: swiftlint ${SWIFT_VERSION} not here: ${files.length} changed Swift files unchecked (hosted apple group checks them)\n`
    );
    return true;
  }
  const head = swiftFindingsOf(files, process.cwd());
  const baseDir = mkdtempSync(join(tmpdir(), "changed-lint-"));
  try {
    writeFileSync(
      join(baseDir, ".swiftlint.yml"),
      gitOut(["show", `${base}:.swiftlint.yml`])
    );
    const existing = files.filter(
      (file) => run(["git", "cat-file", "-e", `${base}:${file}`]).code === 0
    );
    for (const file of existing) {
      mkdirSync(join(baseDir, dirname(file)), { recursive: true });
      writeFileSync(join(baseDir, file), gitOut(["show", `${base}:${file}`]));
    }
    const before =
      existing.length === 0 ? [] : swiftFindingsOf(existing, baseDir);
    const rises = risesOf(before, head);
    const blocking = rises.filter(
      (rise) => classOf("swiftlint", rise.key) === "blocks"
    );
    for (const rise of rises) {
      const line = `${rise.path}: ${rise.key} +${rise.count} since the merge base`;
      process.stdout.write(
        blocking.includes(rise) ? `${line}\n` : `listed: ${line}\n`
      );
    }
    if (blocking.length === 0) {
      process.stdout.write(
        `swiftlint: ${files.length} changed Swift files add no blocking finding\n`
      );
    }
    return blocking.length === 0;
  } finally {
    rmSync(baseDir, { force: true, recursive: true });
  }
};

if (import.meta.main) {
  const base = gitOut(["merge-base", "origin/main", "HEAD"]);
  const changed = gitOut(["diff", "--name-only", "--diff-filter=d", base])
    .split("\n")
    .filter(Boolean);
  const isTsClear = checkTypeScript(
    changed.filter((file) => TS_FILE.test(file))
  );
  const isSwiftClear = checkSwift(
    changed.filter((file) => file.endsWith(".swift")),
    base
  );
  process.exitCode = isTsClear && isSwiftClear ? 0 : 1;
}
