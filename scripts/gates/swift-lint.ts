import { relative } from "node:path";

import { z } from "zod";

import type { GateFinding } from "./findings-baseline";
import { checkFindingBaseline, runFindingGate } from "./findings-baseline";
import { isSwiftTest, swiftCommand } from "./swift-baseline";
import ceilings from "./swift-ceilings.json" with { type: "json" };

export const SWIFT_LINT_ZEROS = [
  "production/force_try",
  "production/force_unwrapping",
];
const LAST_NUMBER = /(?<size>\d+)\D*$/u;
/** The longest, most nested thing each size rule may meet, production and tests apart: the codebase's worst on the day
 * each was set. The baseline only counts violations of SwiftLint's own limits, so without these one could grow without
 * bound. Never rises (baselines.ts). */
const CEILINGS: Record<string, { production: number; tests: number }> =
  ceilings;

export const ceilingFindingsOf = (findings: GateFinding[]): GateFinding[] =>
  findings.flatMap((finding: GateFinding): GateFinding[] => {
    const ceiling =
      CEILINGS[finding.key]?.[
        isSwiftTest(finding.path) ? "tests" : "production"
      ];
    const size = Number(LAST_NUMBER.exec(finding.message)?.groups?.size);
    return ceiling === undefined || size <= ceiling
      ? []
      : [{ ...finding, key: `ceiling/${finding.key}` }];
  });

/** SwiftLint's findings for `files` (every file by default), run from `cwd` with the config there. */
export function readSwiftLintFindings(
  files: string[] = [],
  cwd = process.cwd()
) {
  if (swiftCommand(["swiftlint", "version"]).trim() !== "0.65.1") {
    throw new Error("SwiftLint 0.65.1 required");
  }
  const SwiftLintRowSchema = z.object({
    file: z.string(),
    line: z.number(),
    reason: z.string(),
    rule_id: z.string(),
  });
  const rows = SwiftLintRowSchema.array().parse(
    JSON.parse(
      swiftCommand(
        [
          "swiftlint",
          "lint",
          "--quiet",
          "--no-cache",
          "--reporter",
          "json",
          // Explicit paths still honour `.swiftlint.yml`'s included/excluded, as the repo-wide run does.
          ...(files.length > 0 ? ["--force-exclude", ...files] : []),
        ],
        [0, 2],
        cwd,
        // A few named files take a second; bounded so a hung run fails instead of holding a builder.
        files.length > 0 ? 120_000 : undefined
      )
    )
  );
  const findings = rows.map((row) => {
    const path = row.file.startsWith("/") ? relative(cwd, row.file) : row.file;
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
}
if (import.meta.main) {
  runFindingGate(() =>
    checkFindingBaseline(
      "scripts/gates/swiftlint-baseline.json",
      readSwiftLintFindings(),
      SWIFT_LINT_ZEROS
    )
  );
}
