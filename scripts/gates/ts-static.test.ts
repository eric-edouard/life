import { expect, test } from "bun:test";
import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { execSyncResult } from "../shared/script-cli";
import { baselineProblemsOf, findingCountsOf } from "./findings-baseline";
import { biomeFindingsOf } from "./ts-static";

test("ts-gate-exact-baselines: additions, stale counts and invalid counts fail", () => {
  expect(baselineProblemsOf({ rule: 2 }, { rule: 2 })).toEqual([]);
  for (const actual of [{ rule: 3 }, { rule: 1 }, {}] as Record<
    string,
    number
  >[])
    expect(baselineProblemsOf({ rule: 2 }, actual)).not.toEqual([]);
  expect(baselineProblemsOf({}, { rule: 1 })).not.toEqual([]);
  expect(baselineProblemsOf({ rule: -1 }, {})).not.toEqual([]);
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
  expect(findingCountsOf(finding)).toEqual({ "lint/style/useImportType": 1 });
  expect(finding[0]?.line).toBe(3);
});

const fixtures = JSON.parse(
  readFileSync("rules/biome/fixtures.json", "utf8")
) as { rule: string; bad: string; good: string; path: string }[];
for (const fixture of fixtures) {
  test(`ts-grit-rejections: ${fixture.rule}`, () => {
    const dir = mkdtempSync(join(tmpdir(), "life-grit-"));
    try {
      const config = JSON.parse(readFileSync("biome.json", "utf8"));
      config.vcs = { enabled: false };
      config.extends = [
        resolve("node_modules/ultracite/config/biome/core/biome.jsonc"),
      ];
      for (const plugin of config.plugins) plugin.path = resolve(plugin.path);
      writeFileSync(join(dir, "biome.json"), JSON.stringify(config));
      const file = join(
        dir,
        fixture.path.endsWith(".ts")
          ? fixture.path
          : fixture.path + "/fixture.ts"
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
            "--only=plugin",
            "--reporter=json",
            "--max-diagnostics=none",
            file,
          ],
          { cwd: dir }
        );
        if (!result.stdout) throw new Error(result.stderr);
        const report = JSON.parse(result.stdout);
        const messages = report.diagnostics.filter(
          (d: { category: string }) => d.category === "plugin"
        );
        expect(messages.length > 0).toBe(fails);
        expect([0, 1]).toContain(result.code);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("ts-fallow-rejections: pure-zone effects and native filesystem imports, with Hono outside pure zones", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-fallow-"));
  try {
    mkdirSync(join(dir, "src/core"), { recursive: true });
    mkdirSync(join(dir, "src/http"), { recursive: true });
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
        entry: ["src/**/*.ts"],
        rulePacks: ["policy.json"],
        boundaries: {
          zones: ["core", "records", "wire", "memory-time"].map((name) => ({
            name,
            patterns: [`src/${name}/**`],
          })),
          rules: [{ from: "core", allow: [] }],
        },
      })
    );
    writeFileSync(
      join(dir, "src/core/bad.ts"),
      'import { readFileSync } from "node:fs"; readFileSync("made-up.txt"); fetch("https://example.test");'
    );
    writeFileSync(
      join(dir, "src/http/good.ts"),
      'const c = { req: { query: () => "ok" } }; c.req.query();'
    );
    const result = execSyncResult([
      resolve("node_modules/.bin/fallow"),
      "dead-code",
      "--format",
      "json",
      "--root",
      dir,
    ]);
    const report = JSON.parse(result.stdout);
    if (report.error) throw new Error(report.message);
    expect(
      report.policy_violations.some(
        (row: { rule_id: string }) => row.rule_id === "pure-filesystem"
      )
    ).toBe(true);
    expect(
      report.policy_violations.some(
        (row: { rule_id: string; matched: string }) =>
          row.rule_id === "pure-effects" && row.matched.startsWith("network:")
      )
    ).toBe(true);
    expect(
      report.policy_violations.some((row: { path: string }) =>
        row.path.includes("good.ts")
      )
    ).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
