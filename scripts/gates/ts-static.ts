// Each tool owns one inventory; no network, build, live data or automatic baseline rewrite.

import { relative } from "node:path";

import { isObject } from "@life/server/src/core/settings";
import { z } from "zod";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import type { GateFinding } from "./findings-baseline";
import { checkFindingBaseline, runFindingGate } from "./findings-baseline";
import { withLintSuppressionsFile } from "./lint-suppressions";

const pathOf = (path: string): string =>
  path.startsWith("/") ? relative(process.cwd(), path) : path;
const reportOf = <S extends z.ZodType>(
  command: string[],
  schema: S,
  cwd?: string
): z.infer<S> => {
  const result = execSyncResult(command, { cwd });
  if (![0, 1].includes(result.code)) {
    throw new Error(`${command.join(" ")} (${result.code}): ${result.stderr}`);
  }
  const report: unknown = JSON.parse(result.stdout);
  if (isObject(report) && Boolean(report.error)) {
    throw new Error(
      typeof report.message === "string" ? report.message : String(report.error)
    );
  }
  return schema.parse(report);
};

/**
 * The whole repo, every time. An error over `scripts/gates/lint-suppressions/*.json`'s count for its file and rule
 * blocks, and so does a count that fell (prune it); inline disable comments and nested config files count for nothing;
 * a file that does not parse blocks.
 */
export const LINT_COMMAND = [
  "bun",
  "lint",
  "--type-aware",
  "--no-inline-config",
  "--disable-nested-config",
  "--exit-on-fatal-error",
  "--format=unix",
] as const;

export const lintCommandOf = (suppressionsPath: string): string[] => [
  ...LINT_COMMAND,
  `--suppressions-location=${suppressionsPath}`,
];
const LISTED_LINT = / \[Warning\/(?<rule>[^\]]+)\]$/u;
const BLOCKING_LINT = / \[Error(?:\/[^\]]+)?\]$/u;

/**
 * Warnings (listed rules) as one `listed:` line; error lines are the blocking report, or every other line when none
 * ends like one (a multi-line message's head carries no level). Pure.
 */
export const lintReportOf = (
  stdout: string
): { blocking: string[]; listed: string | undefined } => {
  const rules = new Set<string>();
  let warnings = 0;
  const blocking: string[] = [];
  for (const line of stdout.split("\n").filter(Boolean)) {
    const rule = LISTED_LINT.exec(line)?.groups?.rule;
    if (rule === undefined) {
      blocking.push(line);
    } else {
      warnings += 1;
      rules.add(rule);
    }
  }
  const errors = blocking.filter((line) => BLOCKING_LINT.test(line));
  const listed =
    warnings > 0
      ? `listed: lint: ${warnings} findings of ${rules.size} listed rules (run bun lint to see them)`
      : undefined;
  return { blocking: errors.length > 0 ? errors : blocking, listed };
};

/** Formatting is listed; a file the formatter cannot parse (exit 2) blocks, as malformed JSON did under the old gate. */
const checkFormat = (): void => {
  const fmt = execSyncResult(["bun", "fmt", "--list-different", "."]);
  if (fmt.code === 2) {
    process.stderr.write(`${fmt.stdout}${fmt.stderr}`);
    process.exitCode = 1;
    return;
  }
  if (![0, 1].includes(fmt.code)) {
    throw new Error(`bun fmt (${fmt.code}): ${fmt.stderr}`);
  }
  for (const file of fmt.stdout.split("\n").filter(Boolean)) {
    process.stdout.write(`listed: fmt: ${file} (run bun fmt)\n`);
  }
};

const checkLint = (options?: {
  files?: string[];
  prune?: boolean;
  quiet?: boolean;
}): void => {
  const isPrune = options?.prune === true;
  const files = options?.files ?? [];
  const lint = withLintSuppressionsFile(
    (suppressionsPath) =>
      execSyncResult([
        ...lintCommandOf(suppressionsPath),
        ...(options?.quiet === true ? ["--quiet"] : []),
        ...(isPrune ? ["--prune-suppressions"] : []),
        ...files,
      ]),
    { writeBack: isPrune }
  );
  const { blocking, listed } = lintReportOf(lint.stdout);
  if (listed !== undefined && listed !== "") {
    process.stdout.write(`${listed}\n`);
  }
  if (lint.code !== 0) {
    process.stderr.write(
      `${[...blocking, lint.stderr.trim()].filter(Boolean).join("\n")}\n`
    );
    process.exitCode = 1;
  }
  if (!isPrune && files.length === 0) {
    checkFormat();
  }
};

/** A row of Fallow's JSON report: the fields its categories use, each present on some of them. */
interface DeadCodeRow {
  binary_name?: string;
  export_name?: string;
  from_path?: string;
  from_zone?: string;
  line?: number;
  matched?: string;
  message?: string;
  name?: string;
  path?: string;
  rule_id?: string;
  to_path?: string;
  to_zone?: string;
  used_in?: { line?: number; path?: string }[];
}
export const deadCodeFindingOf = (
  category: string,
  row: DeadCodeRow
): GateFinding => {
  // An import across zones names its two files and zones, in fields of their own.
  const crossing =
    row.from_zone === undefined
      ? undefined
      : `${row.from_zone}->${row.to_zone ?? "?"}`;
  const path = pathOf(
    row.path ?? row.from_path ?? row.used_in?.[0]?.path ?? "package.json"
  );
  const imported = row.to_path === undefined ? "" : pathOf(row.to_path);
  const message =
    crossing !== undefined
      ? `${crossing}: imports ${imported}`
      : (row.message ?? row.name ?? row.export_name ?? category);
  return {
    path,
    line: row.line ?? row.used_in?.[0]?.line ?? 1,
    message: `${category}: ${message}`,
    key: `${path}:${category}:${crossing ?? row.rule_id ?? row.name ?? row.export_name ?? row.binary_name ?? ""}:${row.matched ?? imported}`,
  };
};
const DeadCodeRowSchema = z.object({
  binary_name: z.string().optional(),
  export_name: z.string().optional(),
  from_path: z.string().optional(),
  from_zone: z.string().optional(),
  line: z.number().optional(),
  matched: z.string().optional(),
  message: z.string().optional(),
  name: z.string().optional(),
  path: z.string().optional(),
  rule_id: z.string().optional(),
  to_path: z.string().optional(),
  to_zone: z.string().optional(),
  used_in: z
    .array(
      z.object({ line: z.number().optional(), path: z.string().optional() })
    )
    .optional(),
});
const DeadCodeReportSchema = z
  .object({
    summary: z.record(z.string(), z.number()),
  })
  .loose();

const deadCodeFindings = (): GateFinding[] => {
  const report = reportOf(
    ["node_modules/.bin/fallow", "dead-code", "--format", "json"],
    DeadCodeReportSchema
  );
  // All summary categories are consumed; a new tool category cannot silently bypass the gate.
  return Object.entries(report.summary).flatMap(([category, count]) => {
    if (category === "total_issues" || count === 0) {
      return [];
    }
    const rows = report[category];
    if (!Array.isArray(rows)) {
      throw new TypeError(`Unmapped Fallow category ${category}`);
    }
    return DeadCodeRowSchema.array()
      .parse(rows)
      .map((row) => deadCodeFindingOf(category, row));
  });
};
const HealthReportSchema = z.object({
  findings: z.array(
    z.object({
      exceeded: z.string(),
      line: z.number(),
      name: z.string(),
      path: z.string(),
    })
  ),
  shallow_directories: z.object({
    directories: z.array(
      z.object({ anchor_file: z.string(), path: z.string() })
    ),
  }),
});
const SuppressionsReportSchema = z.object({
  files: z.array(
    z.object({
      path: z.string(),
      suppressions: z.array(
        z.object({
          kind: z.string().optional(),
          line: z.number().optional(),
        })
      ),
    })
  ),
});
const DupesReportSchema = z.object({
  clone_groups: z.array(
    z.object({
      fingerprint: z.string(),
      instances: z.array(
        z.object({ file: z.string(), start_line: z.number() })
      ),
    })
  ),
});
interface HealthReport {
  findings: { exceeded: string; line: number; name: string; path: string }[];
  shallow_directories: {
    directories: { anchor_file: string; path: string }[];
  };
}
const TEST_FILE = /\.(?:test|spec)\.[cm]?tsx?$/u;
/** File-length and complexity findings skip tests; dead code, policy and shallow directories still check them. */
export const healthFindingsOf = (health: HealthReport): GateFinding[] => {
  const findings: GateFinding[] = [];
  for (const row of health.findings) {
    const path = pathOf(row.path);
    if (TEST_FILE.test(path)) {
      continue;
    }
    findings.push({
      path,
      line: row.line,
      message: `health/${row.exceeded}: ${row.name}`,
      key: `${path}:health/${row.exceeded}:${row.name}`,
    });
  }
  for (const row of health.shallow_directories.directories) {
    findings.push({
      path: row.anchor_file,
      line: 1,
      message: `shallow directory ${row.path}`,
      key: `${row.path}:shallow-directory`,
    });
  }
  return findings;
};
const healthFindings = (): GateFinding[] =>
  healthFindingsOf(
    reportOf(
      [
        "node_modules/.bin/fallow",
        "health",
        "--complexity",
        "--shallow-directories",
        "--file-scores",
        "--max-file-lines",
        "800",
        "--format",
        "json",
      ],
      HealthReportSchema
    )
  );
interface SuppressionFile {
  path: string;
  suppressions: { line?: number; kind?: string }[];
}
/** Every `fallow-ignore` marker is a finding, so the shrinking baseline ratchets them. */
const suppressionFindingsOf = (files: SuppressionFile[]): GateFinding[] =>
  files.flatMap((file) =>
    file.suppressions.map((marker) => ({
      path: pathOf(file.path),
      line: marker.line ?? 1,
      message: `fallow-ignore ${marker.kind ?? "all"}: fix the finding instead`,
      key: `${pathOf(file.path)}:suppression:${marker.kind ?? "all"}`,
    }))
  );
const readFallowFindings = (): GateFinding[] => [
  ...deadCodeFindings(),
  ...healthFindings(),
  ...suppressionFindingsOf(
    reportOf(
      ["node_modules/.bin/fallow", "suppressions", "--format", "json"],
      SuppressionsReportSchema
    ).files
  ),
];
/** Rule-pack findings have their own shrinking inventory: it is where a new rule's legacy sites are listed. */
const checkFallowBaselines = (findings: GateFinding[]): void => {
  const isPolicy = (f: GateFinding): boolean =>
    f.key.includes(":policy_violations:");
  checkFindingBaseline(
    TS_BASELINES.fallow,
    findings.filter((f) => !isPolicy(f)),
    [],
    { tool: "fallow" }
  );
  checkFindingBaseline(
    TS_BASELINES.fallowPolicy,
    findings.filter(isPolicy),
    [],
    {
      tool: "fallow",
    }
  );
};
const readDupeFindings = (): GateFinding[] => {
  const report = reportOf(
    [
      "node_modules/.bin/fallow",
      "dupes",
      "--mode",
      "mild",
      "--near",
      "--skip-local",
      "--no-fragments",
      "--format",
      "json",
    ],
    DupesReportSchema
  );
  return report.clone_groups.flatMap((group) =>
    group.instances.map((row) => ({
      key: `${row.file}:${group.fingerprint}`,
      line: row.start_line,
      message: `mild clone ${group.fingerprint}`,
      path: row.file,
    }))
  );
};
const TS_BASELINES = {
  fallow: "scripts/gates/fallow-baseline.json",
  dupes: "scripts/gates/fallow-dupes-baseline.json",
  fallowPolicy: "scripts/gates/fallow-policy-baseline.json",
};
if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      "prune-suppressions": { type: "boolean" },
      quiet: { type: "boolean" },
    },
    usage:
      "Usage: bun scripts/gates/ts-static.ts <lint [--prune-suppressions] [--quiet] [files...]|fallow|dupes>",
  });
  try {
    const [kind, ...rest] = positionals;
    if (kind === "lint") {
      checkLint({
        files: rest,
        prune: values["prune-suppressions"] === true,
        quiet: values.quiet === true,
      });
    } else {
      runFindingGate((): void => {
        if (kind === "fallow") {
          checkFallowBaselines(readFallowFindings());
        } else if (kind === "dupes") {
          checkFindingBaseline(TS_BASELINES.dupes, readDupeFindings(), [], {
            tool: "dupes",
          });
        } else {
          throw new Error("Expected lint, fallow or dupes");
        }
      });
    }
  } catch (error) {
    runFindingGate((): never => {
      throw error;
    });
  }
}

export {
  readDupeFindings,
  readFallowFindings,
  suppressionFindingsOf,
  TS_BASELINES,
};
