import { checkFindingBaseline, runFindingGate } from "./findings-baseline";
import { isSwiftTest, swiftCommand, swiftPath } from "./swift-baseline";

export const SWIFT_LINT_ZEROS = [
  "production/force_try",
  "production/force_unwrapping",
];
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
  return rows.map((row) => {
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
