import { describe, expect, it, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import {
  baselineProblemsOf,
  findingCountsOf,
  risingFindingsOf,
} from "./findings-baseline";
import { biomeFindingsOf, scopedBiomeProblemsOf } from "./ts-static";

describe("ts-static 1", () => {
  test("ts-gate-exact-baselines: additions, stale counts and invalid counts fail", (): void => {
    expect(baselineProblemsOf({ rule: 2 }, { rule: 2 })).toStrictEqual([]);
    for (const actual of [{ rule: 3 }, { rule: 1 }, {}] as Record<
      string,
      number
    >[]) {
      expect(baselineProblemsOf({ rule: 2 }, actual)).not.toStrictEqual([]);
    }
    expect(baselineProblemsOf({}, { rule: 1 })).not.toStrictEqual([]);
    expect(baselineProblemsOf({ rule: -1 }, {})).not.toStrictEqual([]);
    const finding = biomeFindingsOf({
      diagnostics: [
        {
          category: "lint/style/useImportType",
          message: "type",
          severity: "error",
          location: { path: "a.ts", start: { line: 3 } },
        },
      ],
    });
    expect(findingCountsOf(finding)).toStrictEqual({
      "lint/style/useImportType": 1,
    });
    expect(finding[0]?.line).toBe(3);
  });
});

const fixtures = JSON.parse(
  readFileSync("rules/biome/fixtures.json", "utf8")
) as {
  rule: string;
  bad: string;
  good: string;
  path: string;
  message: string | null;
  plugin?: string;
  category?: string;
}[];
for (const fixture of fixtures) {
  test(`ts-grit-rejections: ${fixture.rule}`, (): void => {
    const dir = mkdtempSync(join(tmpdir(), "life-grit-"));
    try {
      const config = JSON.parse(readFileSync("biome.json", "utf8"));
      config.vcs = { enabled: false };
      config.extends = [
        resolve("node_modules/ultracite/config/biome/core/biome.jsonc"),
      ];
      for (const plugin of config.plugins) {
        plugin.path = resolve(plugin.path);
      }
      writeFileSync(join(dir, "biome.json"), JSON.stringify(config));
      const file = join(
        dir,
        fixture.path.endsWith(".ts")
          ? fixture.path
          : `${fixture.path}/fixture.ts`
      );
      mkdirSync(dirname(file), { recursive: true });
      for (const [source, fails] of [
        [fixture.bad, true],
        [fixture.good, false],
      ] as const) {
        writeFileSync(file, source);
        const result = execSyncResult(
          [
            resolve("node_modules/.bin/biome"),
            "lint",
            `--config-path=${dir}`,
            `--only=${fixture.category ?? "plugin"}`,
            "--reporter=json",
            "--max-diagnostics=none",
            file,
          ],
          { cwd: dir }
        );
        if (!result.stdout) {
          throw new Error(result.stderr);
        }
        const report = JSON.parse(result.stdout);
        const messages = report.diagnostics.filter(
          (d: { category: string }): boolean =>
            d.category === (fixture.category ?? "plugin")
        );
        expect(
          messages.map((d: { message: string }): string => d.message)
        ).toStrictEqual(
          fails && fixture.message !== null ? [fixture.message] : []
        );
        expect([0, 1]).toContain(result.code);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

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
    const pack = JSON.parse(readFileSync("rules/fallow/life.json", "utf8"));
    writeFileSync(join(dir, "policy.json"), JSON.stringify(pack));
    writeFileSync(
      join(dir, ".fallowrc.json"),
      JSON.stringify({
        entry: [`${source}**/*.ts`],
        rulePacks: ["policy.json"],
        boundaries: {
          // Every zone a rule names must exist, or Fallow refuses the pack.
          zones: [
            ...new Set<string>(
              pack.rules.flatMap((r: { zones?: string[] }) => r.zones ?? [])
            ),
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
    const report = JSON.parse(result.stdout);
    if (report.error) {
      throw new Error(report.message);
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
          (row: { rule_id: string; path: string }): boolean =>
            row.rule_id === rule && row.path === source + file
        )
      ).toBe(true);
    }
    expect(
      report.policy_violations.some((row: { path: string }): boolean =>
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

describe("scoped-biome-keeps-local-allowances: global baselines cannot hide a new rule 3", (): void => {
  it("scoped-biome-keeps-local-allowances: global baselines cannot hide a new rule", (): void => {
    const finding = {
      key: "lint/rule",
      path: "made-up.ts",
      line: 1,
      message: "rule",
    };
    expect(scopedBiomeProblemsOf([finding], [finding])).toStrictEqual([]);
    expect(scopedBiomeProblemsOf([finding], [])).toStrictEqual([]);
    expect(scopedBiomeProblemsOf([], [finding])).toHaveLength(1);
    expect(scopedBiomeProblemsOf([finding], [finding, finding])).toHaveLength(
      1
    );
  });
});

type FixtureRun = (...args: string[]) => ReturnType<typeof execSyncResult>;
const scopedLintFixture = async (): Promise<
  ReturnType<typeof testWorkspace> & { run: FixtureRun }
> => {
  const ws = testWorkspace();
  await mkdir(join(ws.path, "node_modules/.bin"), { recursive: true });
  await Promise.all([
    writeFile(join(ws.path, "biome.json"), "{}"),
    writeFile(join(ws.path, "deleted.ts"), "export const removed = 1;"),
    writeFile(
      join(ws.path, "node_modules/.bin/biome"),
      '#!/bin/sh\nfor path in "$@"; do case "$path" in *.ts) [ -f "$path" ] || { echo "missing file" >&2; exit 2; } ;; esac; done\necho \'{"diagnostics":[]}\'\n',
      { mode: 0o755 }
    ),
  ]);
  const run: FixtureRun = (...args: string[]) =>
    execSyncResult(args, { cwd: ws.path });
  run("git", "init", "-q");
  run("git", "add", "biome.json", "deleted.ts");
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
  await rm(join(ws.path, "deleted.ts"));
  return Object.assign(ws, { run });
};

describe("ts-static 4", () => {
  test("scoped-biome-includes-deletions: deleting a script is checked against its base and a typo is rejected", async () => {
    using fixture = await scopedLintFixture();
    const { run } = fixture;
    const script = resolve("scripts/gates/ts-static.ts");
    expect(run("bun", script, "biome", "deleted.ts").code).toBe(0);
    const typo = run("bun", script, "biome", "never-existed.ts");
    expect(typo.code).toBe(1);
    expect(typo.stderr).toContain("exists in neither tree");
  });
});
