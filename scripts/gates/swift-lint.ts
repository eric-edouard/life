import type { GateFinding } from "./findings-baseline";
import { checkFindingBaseline, runFindingGate } from "./findings-baseline";
import { isSwiftTest, swiftCommand, swiftPath } from "./swift-baseline";

export const SWIFT_LINT_ZEROS = [
  "production/force_try",
  "production/force_unwrapping",
];
/** The longest, most nested thing each size rule may meet, as [production, tests]: the codebase's worst on the day it was
 * set. The baseline only counts violations of SwiftLint's own limits, so without these one could grow without bound. */
const SWIFT_CEILINGS: Record<string, [number, number]> = {
  closure_body_length: [76, 30],
  cyclomatic_complexity: [34, 17],
  file_length: [787, 785],
  function_body_length: [121, 604],
  type_body_length: [636, 439],
};
const LAST_NUMBER = /(\d+)\D*$/;

export function ceilingFindingsOf(findings: GateFinding[]): GateFinding[] {
  return findings.flatMap((finding) => {
    const rule = finding.key;
    const ceiling = SWIFT_CEILINGS[rule]?.[isSwiftTest(finding.path) ? 1 : 0];
    const size = Number(LAST_NUMBER.exec(finding.message)?.[1]);
    return ceiling === undefined || size <= ceiling
      ? []
      : [{ ...finding, key: `ceiling/${rule}` }];
  });
}

export function readSwiftLintFindings() {
  if (swiftCommand(["swiftlint", "version"]).trim() !== "0.65.1") {
    throw new Error("SwiftLint 0.65.1 required");
  }
  const rows = JSON.parse(
    swiftCommand(
      ["swiftlint", "lint", "--quiet", "--no-cache", "--reporter", "json"],
      [0, 2]
    )
  ) as { file: string; line: number; reason: string; rule_id: string }[];
  const findings = rows.map((row) => {
    const path = swiftPath(row.file);
    const safety = ["force_try", "force_unwrapping"].includes(row.rule_id);
    return {
      key: safety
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
