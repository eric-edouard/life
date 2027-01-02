import { describe, expect, it, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import {
  baselineProblemsOf,
  findingCountsOf,
  risingFindingsOf,
} from "./findings-baseline";
import {
  deadCodeFindingOf,
  healthFindingsOf,
  LINT_COMMAND,
  lintReportOf,
  TS_BASELINES,
} from "./ts-static";

describe("ts-static 1", () => {
  test("ts-gate-exact-baselines: additions and invalid counts fail while reductions within ceiling pass", (): void => {
    expect(baselineProblemsOf({ rule: 2 }, { rule: 2 })).toStrictEqual([]);
    expect(baselineProblemsOf({ rule: 2 }, { rule: 1 })).toStrictEqual([]);
    expect(baselineProblemsOf({ rule: 2 }, {})).toStrictEqual([]);
    expect(baselineProblemsOf({ rule: 2 }, { rule: 3 })).not.toStrictEqual([]);
    expect(baselineProblemsOf({}, { rule: 1 })).not.toStrictEqual([]);
    expect(baselineProblemsOf({ rule: -1 }, {})).not.toStrictEqual([]);
    expect(
      findingCountsOf([{ key: "rule", line: 3, message: "m", path: "a.ts" }])
    ).toStrictEqual({ rule: 1 });
  });
});

const fixtures = z
  .array(
    z.object({
      bad: z.string(),
      good: z.string(),
      message: z.string().nullable(),
      path: z.string(),
      rule: z.string(),
    })
  )
  .parse(JSON.parse(readFileSync("rules/lint/fixtures.json", "utf8")));
/** What the real config reports for one snippet at its path, for one rule (`life/x` → `life(x)`). */
const lintMessagesOf = async (
  rule: string,
  path: string,
  source: string
): Promise<string[]> => {
  const proc = Bun.spawn(
    [
      "bun",
      "lint",
      "--no-inline-config",
      "--format=json",
      "--stdin",
      `--stdin-filename=${path}`,
    ],
    { stdin: new Response(source), stdout: "pipe", stderr: "pipe" }
  );
  const [stdout, code] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.exited,
  ]);
  if (![0, 1].includes(code)) {
    throw new Error(`bun lint exited ${code} on ${path}`);
  }
  const [plugin, name] = rule.includes("/")
    ? rule.split("/")
    : ["eslint", rule];
  const code_ = `${plugin}(${name})`;
  // A configured message is the help of core rules (no-restricted-imports) and the message of Life's own.
  return z
    .object({
      diagnostics: z.array(
        z.object({
          code: z.string(),
          help: z.string().optional(),
          message: z.string(),
        })
      ),
    })
    .parse(JSON.parse(stdout))
    .diagnostics.filter((d) => d.code === code_)
    .map((d) => d.help ?? d.message);
};
describe("lint fixtures", () => {
  test.concurrent.each(fixtures)(
    "lint-rule-rejections: $rule at $path",
    async (fixture): Promise<void> => {
      const [bad, good] = await Promise.all([
        lintMessagesOf(fixture.rule, fixture.path, fixture.bad),
        lintMessagesOf(fixture.rule, fixture.path, fixture.good),
      ]);
      expect(bad).toStrictEqual(
        fixture.message === null ? [] : [fixture.message]
      );
      expect(good).toStrictEqual([]);
    }
  );
});

describe("lint report", () => {
  test("lint-listed-summary: warnings become one listed line, errors and gate notes block", () => {
    expect(
      lintReportOf(
        [
          "a.ts:1:1: Use the 'u' flag. [Warning/eslint(require-unicode-regexp)]",
          "a.ts:2:1: Use the 'u' flag. [Warning/eslint(require-unicode-regexp)]",
          "b.ts:3:1: Promises must be awaited. [Error/typescript(no-floating-promises)]",
        ].join("\n")
      )
    ).toStrictEqual({
      blocking: [
        "b.ts:3:1: Promises must be awaited. [Error/typescript(no-floating-promises)]",
      ],
      listed:
        "listed: lint: 2 findings of 1 listed rules (run bun lint to see them)",
    });
    expect(lintReportOf("")).toStrictEqual({ blocking: [], listed: undefined });
    // A multi-line warning's head has no level: it never leads the blocking report while an error line exists.
    expect(
      lintReportOf(
        [
          "a.ts:1:1: `x` is deprecated:",
          "```ts",
          "b.ts:3:1: Bad. [Error/eslint(eqeqeq)]",
          "3 problems",
        ].join("\n")
      ).blocking
    ).toStrictEqual(["b.ts:3:1: Bad. [Error/eslint(eqeqeq)]"]);
  });
  test("lint-ignores-nested-config: a folder's own config file cannot switch a rule off", () => {
    expect(LINT_COMMAND).toContain("--disable-nested-config");
    expect(LINT_COMMAND).toContain("--no-inline-config");
  });
});

test("ts-fallow-rejections: every policy rejects its bad file and permits read helpers and Hono queries", (): void => {
  const dir = mkdtempSync(join(tmpdir(), "life-fallow-"));
  try {
    const source = "apps/server/src/";
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "made-up-policy-fixture",
        private: true,
        type: "module",
      })
    );
    const pack = z
      .object({
        rules: z.array(
          z.object({ zones: z.array(z.string()).optional() }).loose()
        ),
      })
      .loose()
      .parse(JSON.parse(readFileSync("rules/fallow/life.json", "utf8")));
    writeFileSync(join(dir, "policy.json"), JSON.stringify(pack));
    writeFileSync(
      join(dir, ".fallowrc.json"),
      JSON.stringify({
        entry: [`${source}**/*.ts`],
        rulePacks: ["policy.json"],
        boundaries: {
          // Every zone a rule names must exist, or Fallow refuses the pack.
          zones: [
            ...new Set<string>(pack.rules.flatMap((r) => r.zones ?? [])),
          ].map((name): { name: string; patterns: string[] } => ({
            name,
            patterns: [`${source}${name.replace("-pure", "")}/**`],
          })),
          rules: [{ from: "core-pure", allow: [] }],
        },
      })
    );
    const files = {
      "core/effects-bad.ts":
        'import { readFileSync } from "node:fs"; readFileSync("made-up.txt"); fetch("https://example.test");',
      "core/storage-bad.ts":
        'Bun.write("made-up.txt", "fixture"); Bun.file("made-up.txt");',
      "host/http/hono-good.ts":
        'const c = { req: { query: () => "ok" } }; c.req.query();',
      "host/helpers/cli-bad.ts":
        'import { Command } from "commander"; new Command();',
      "host/http/tools/send-bad.ts":
        'import { sendOnAnswer } from "../../../memory/owner-requests/owner-request-send"; sendOnAnswer();',
      "memory/send-bad.ts":
        'import { sendOnAnswer } from "./owner-requests/owner-request-send"; sendOnAnswer();',
      "memory/matters/send-bad.ts":
        'import { sendOnAnswer } from "../owner-requests/owner-request-send"; sendOnAnswer();',
      "host/http/tools/send-good.ts":
        'import { sinceOf } from "../../../memory/owner-requests/owner-request-send"; console.log(sinceOf());',
      "memory/owner-requests/owner-request-send.ts":
        "export function sendOnAnswer() {} export function sinceOf() { return 0; }",
    };
    for (const [file, content] of Object.entries(files)) {
      const target = join(dir, source, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    const result = execSyncResult([
      resolve("node_modules/.bin/fallow"),
      "dead-code",
      "--format",
      "json",
      "--root",
      dir,
    ]);
    const report = z
      .object({
        error: z.unknown().optional(),
        message: z.string().optional(),
        policy_violations: z
          .array(z.object({ path: z.string(), rule_id: z.string() }))
          .default([]),
      })
      .parse(JSON.parse(result.stdout));
    const hasError = Boolean(report.error);
    if (hasError) {
      throw new Error(report.message ?? String(report.error));
    }
    for (const [rule, file] of [
      ["pure-filesystem", "core/effects-bad.ts"],
      ["pure-effects", "core/effects-bad.ts"],
      ["pure-bun-storage", "core/storage-bad.ts"],
      ["cli-isolation", "host/helpers/cli-bad.ts"],
      ["send-door", "host/http/tools/send-bad.ts"],
      ["send-door", "memory/send-bad.ts"],
      ["send-door", "memory/matters/send-bad.ts"],
    ]) {
      expect(
        report.policy_violations.some(
          (row): boolean => row.rule_id === rule && row.path === source + file
        )
      ).toBe(true);
    }
    expect(
      report.policy_violations.some((row): boolean =>
        row.path.endsWith("-good.ts")
      )
    ).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("hygiene regressions 2", (): void => {
  it("ts-gate-bounded-diagnostics: a growing rule reports changed files only, with a per-rule bound", (): void => {
    // regression case: ts-gate-bounded-diagnostics
    const finding = (
      path: string
    ): { path: string; key: string; line: number; message: string } => ({
      path,
      key: "lint/rule",
      line: 1,
      message: "rule",
    });
    const candidateLimit = 5;
    const old = Array.from(
      { length: 12_027 },
      (): { path: string; key: string; line: number; message: string } =>
        finding("old.ts")
    );
    const added = finding("changed.ts");
    expect(
      risingFindingsOf(
        [...old, added],
        { "lint/rule": old.length },
        new Set(["changed.ts"])
      )
    ).toStrictEqual([added]);
    expect(
      risingFindingsOf(
        [
          ...old,
          ...Array.from(
            { length: 8 },
            (): { path: string; key: string; line: number; message: string } =>
              added
          ),
        ],
        { "lint/rule": old.length },
        new Set(["changed.ts"])
      )
    ).toHaveLength(candidateLimit);
    expect(
      risingFindingsOf([added], { "lint/rule": 1 }, new Set(["changed.ts"]))
    ).toStrictEqual([]);
  });
});

type FixtureRun = (...args: string[]) => ReturnType<typeof execSyncResult>;
const SHRINK_SCAN_JSON = JSON.stringify({ clone_groups: [] });

const setupShrinkPatchFixture = async (
  ws: ReturnType<typeof testWorkspace>
): Promise<{ file: string; run: FixtureRun }> => {
  const file = join(ws.path, TS_BASELINES.dupes);
  await mkdir(join(ws.path, "node_modules/.bin"), { recursive: true });
  await mkdir(join(ws.path, "scripts/gates"), { recursive: true });
  await Promise.all([
    writeFile(
      join(ws.path, "node_modules/.bin/fallow"),
      "#!/bin/sh\ncat scan.json\n",
      { mode: 0o755 }
    ),
    writeFile(file, '{"old.ts:clone": 2}\n'),
    writeFile(join(ws.path, "scan.json"), SHRINK_SCAN_JSON),
  ]);
  const run: FixtureRun = (...args: string[]) =>
    execSyncResult(args, { cwd: ws.path });
  run("git", "init", "-q");
  run("git", "add", TS_BASELINES.dupes);
  run(
    "git",
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-qm",
    "base"
  );
  run("git", "update-ref", "refs/remotes/origin/main", "HEAD");
  return { file, run };
};

describe("ts-static 6", () => {
  it("emits an idempotent downward-only diff from shrink-baselines --patch without mutating disk", async () => {
    using ws = testWorkspace();
    const { file, run } = await setupShrinkPatchFixture(ws);
    const shrink = resolve("scripts/gates/shrink-baselines.ts");
    const patch = run("bun", shrink, "--patch", "dupes");
    expect(patch.code).toBe(0);
    expect(await readFile(file, "utf8")).toBe('{"old.ts:clone": 2}\n');
    expect(
      execSyncResult(["git", "apply", "-"], {
        cwd: ws.path,
        stdin: patch.stdout,
      }).code
    ).toBe(0);
    expect(await readFile(file, "utf8")).toBe("{}\n");
    expect(run("bun", shrink, "--patch", "dupes")).toMatchObject({
      code: 0,
      stdout: "",
    });
  });
});

test("boundary-finding-names-the-import: an import across zones says which file, which zones and what it imports", () => {
  expect(
    deadCodeFindingOf("boundary_violations", {
      from_path: "apps/a/one.ts",
      from_zone: "a",
      line: 3,
      to_path: "apps/b/two.ts",
      to_zone: "b",
    })
  ).toStrictEqual({
    key: "apps/a/one.ts:boundary_violations:a->b:apps/b/two.ts",
    line: 3,
    message: "boundary_violations: a->b: imports apps/b/two.ts",
    path: "apps/a/one.ts",
  });
});

test("health-skips-test-files: file-length and complexity findings skip test files while keeping prod files and shallow directories", () => {
  expect(
    healthFindingsOf({
      findings: [
        {
          exceeded: "file_lines",
          line: 1,
          name: "<file>",
          path: "apps/server/src/a.test.ts",
        },
        {
          exceeded: "cyclomatic",
          line: 12,
          name: "bigHelper",
          path: "apps/server/src/a.spec.tsx",
        },
        {
          exceeded: "file_lines",
          line: 1,
          name: "<file>",
          path: "apps/server/src/prod.ts",
        },
      ],
      shallow_directories: {
        directories: [
          {
            anchor_file: "apps/server/src/thin/index.ts",
            path: "apps/server/src/thin",
          },
        ],
      },
    })
  ).toStrictEqual([
    {
      key: "apps/server/src/prod.ts:health/file_lines:<file>",
      line: 1,
      message: "health/file_lines: <file>",
      path: "apps/server/src/prod.ts",
    },
    {
      key: "apps/server/src/thin:shallow-directory",
      line: 1,
      message: "shallow directory apps/server/src/thin",
      path: "apps/server/src/thin/index.ts",
    },
  ]);
});
