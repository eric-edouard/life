// `bun run lint:changed`: the lint proof a builder cites before landing, in seconds. It lints only the files changed
// since the merge base with origin/main, judged as the promotion's gates judge them: `bun lint` with the suppressions
// file (a file one over its count fails), and SwiftLint per file and rule against the same file at the merge base. Then
// the checks that keep the folders in order and their pages true, for the kind of file changed. It
// never runs at the door: main admits on review (`scripts/doors/merge-pr.ts`); the repo-wide gates stay promotion's.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import { classOf } from "./finding-classes";
import type { GateFinding } from "./findings-baseline";
import { withLintSuppressionsFile } from "./lint-suppressions";
import { checkPlatformParity } from "./platform-parity";
import { readSwiftLintFindings } from "./swift-lint";
import { lintCommandOf, lintReportOf } from "./ts-static";

const TIMEOUT_MS = 120_000;
const SwiftLintConfig = z.object({ included: z.array(z.string()) });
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

/**
 * Per rule, how many more findings `head` has than `base`, as `swiftlint-baseline.json` counts them: a finding that moves
 * between files (a split, a rename) is no rise. Pure.
 */
export const risesOf = (
  base: GateFinding[],
  head: GateFinding[]
): { count: number; key: string }[] => {
  const countsOf = (findings: GateFinding[]) => {
    const counts = new Map<string, number>();
    for (const finding of findings) {
      counts.set(finding.key, (counts.get(finding.key) ?? 0) + 1);
    }
    return counts;
  };
  const before = countsOf(base);
  return [...countsOf(head)].flatMap(([key, count]) => {
    const rise = count - (before.get(key) ?? 0);
    return rise > 0 ? [{ count: rise, key }] : [];
  });
};

/** The command that lowers the touched files' stale suppression counts, when lint says some no longer occur. */
export const pruneHintOf = (output: string, files: string[]) =>
  output.includes("do not occur anymore")
    ? `prune them (counts only go down): bun scripts/gates/ts-static.ts lint --prune-suppressions ${files.join(" ")}`
    : undefined;

const checkTypeScript = (files: string[]): boolean => {
  if (files.length === 0) {
    return true;
  }
  const lint = withLintSuppressionsFile((suppressionsPath) =>
    run([...lintCommandOf(suppressionsPath), ...files])
  );
  const { blocking, listed } = lintReportOf(lint.stdout);
  if (listed !== undefined) {
    process.stdout.write(`${listed}\n`);
  }
  if (lint.code === 0) {
    process.stdout.write(`bun lint: ${files.length} changed files clear\n`);
    return true;
  }
  const prune = pruneHintOf(`${lint.stdout}\n${lint.stderr}`, files);
  process.stderr.write(
    `${[...blocking, lint.stderr.trim(), prune].filter(Boolean).join("\n")}\n`
  );
  return false;
};

/** `files` holds every Swift path touched since `base`, on either side: untouched files lint alike, so the difference
 * per rule over these is the gate's. */
const checkSwift = (files: string[], base: string): boolean => {
  const atHead = files.filter((file) => existsSync(file));
  const atBase = files.filter(
    (file) => run(["git", "cat-file", "-e", `${base}:${file}`]).code === 0
  );
  if (files.length === 0) {
    return true;
  }
  if (
    Bun.which("swiftlint") === null ||
    run(["swiftlint", "version"]).stdout.trim() !== SWIFT_VERSION
  ) {
    process.stdout.write(
      `listed: swiftlint ${SWIFT_VERSION} not here: ${files.length} changed Swift files unchecked (hosted apple group checks them)\n`
    );
    return true;
  }
  const head = atHead.length === 0 ? [] : readSwiftLintFindings(atHead);
  // Real path: SwiftLint reports `/private/var/…` for macOS `/var/…`, which would match no file at the base.
  const baseDir = realpathSync(mkdtempSync(join(tmpdir(), "changed-lint-")));
  try {
    writeFileSync(
      join(baseDir, ".swiftlint.yml"),
      gitOut(["show", `${base}:.swiftlint.yml`])
    );
    for (const file of atBase) {
      mkdirSync(join(baseDir, dirname(file)), { recursive: true });
      writeFileSync(join(baseDir, file), gitOut(["show", `${base}:${file}`]));
    }
    const before =
      atBase.length === 0 ? [] : readSwiftLintFindings(atBase, baseDir);
    const rises = risesOf(before, head);
    const blocking = rises.filter(
      (rise) => classOf("swiftlint", rise.key) === "blocks"
    );
    for (const rise of rises) {
      const line = `swiftlint: ${rise.key} +${rise.count} since the merge base`;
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

const orderTestsOf = (names: string) =>
  names.split(" ").map((name) => `scripts/gates/${name}.test.ts`);

/** The order tests a change can break: folder pages always, then the server's, the iPhone app's, or Android's. Pure. */
export const orderTestsFor = (changed: string[]): string[] => [
  ...orderTestsOf("folder-pages"),
  ...(changed.some((file) => TS_FILE.test(file))
    ? orderTestsOf("surfaces platform-questions")
    : []),
  ...(changed.some((file) => file.endsWith(".swift"))
    ? orderTestsOf("ios-destinations ios-folders ios-life-store")
    : []),
  ...(changed.some((file) => file.endsWith(".kt"))
    ? orderTestsOf("android-layers")
    : []),
];

/** Each import of a changed file that crosses a zone the wrong way, and the order tests. */
const checkOrder = (changed: string[], base: string): boolean => {
  if (changed.length === 0) {
    return true;
  }
  const crossings = run([
    "node_modules/.bin/fallow",
    "architecture",
    "--boundaries",
    "--quiet",
    "--changed-since",
    base,
  ]);
  // A busy computer parses the repo past Bun's 5 seconds a test.
  const tests = run([
    "bun",
    "test",
    `--timeout=${TIMEOUT_MS}`,
    ...orderTestsFor(changed),
  ]);
  if (crossings.code === 0 && tests.code === 0) {
    process.stdout.write("folder order: clear\n");
    return true;
  }
  for (const { code, stderr, stdout } of [crossings, tests]) {
    if (code !== 0) {
      process.stderr.write(`${stdout}${stderr}\n`);
    }
  }
  process.stderr.write(
    "folder order: fix what your change broke; what main already fails, name in the PR\n"
  );
  return false;
};

if (import.meta.main) {
  const base = gitOut(["merge-base", "origin/main", "HEAD"]);
  // Both sides of a rename and deletion, plus files not yet added: whatever the gate would lint differently.
  const changed = [
    ...gitOut(["diff", "--name-only", "--no-renames", base]).split("\n"),
    ...gitOut(["ls-files", "--others", "--exclude-standard"]).split("\n"),
  ].filter(Boolean);
  const isTsClear = checkTypeScript(
    changed.filter((file) => TS_FILE.test(file) && existsSync(file))
  );
  // Only what the repo-wide run lints: `.swiftlint.yml`'s included folders (its excluded ones via `--force-exclude`).
  const config: unknown = Bun.YAML.parse(
    readFileSync(".swiftlint.yml", "utf-8")
  );
  const { included } = SwiftLintConfig.parse(config);
  const isSwiftClear = checkSwift(
    changed.filter(
      (file) =>
        file.endsWith(".swift") &&
        included.some((folder) => file.startsWith(`${folder}/`))
    ),
    base
  );
  const isOrdered = checkOrder(changed, base);
  const isParityClear = checkPlatformParity(changed, base);
  process.exitCode =
    isTsClear && isSwiftClear && isOrdered && isParityClear ? 0 : 1;
}
