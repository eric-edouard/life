const PERIPHERY_INPUT =
  /^\.periphery\.yml$|^scripts\/gates\/(?:swift-periphery|periphery-baseline)/;
const AST_INPUT =
  /^sgconfig\.yml$|^rules\/swift|^scripts\/gates\/swift-(?:ast|baseline)/;
const LINT_INPUT =
  /^\.swiftlint\.yml$|^scripts\/gates\/swift(?:-lint|lint-baseline|-baseline)/;
// Swift-only work pays for Swift gates; TypeScript pushes keep the fast path.
export function swiftGateStepsOf(
  files: string[] | null,
  full: boolean,
  platform: NodeJS.Platform = process.platform
): Record<string, string[]> {
  if (platform !== "darwin") {
    return {};
  }
  const swift =
    full || files === null || files.some((file) => file.endsWith(".swift"));
  const has = (pattern: RegExp) =>
    files?.some((file) => pattern.test(file)) ?? false;
  const steps: Record<string, string[]> = {};
  if (swift || has(LINT_INPUT)) {
    steps.swiftlint = ["bun", "scripts/gates/swift-lint.ts"];
  }
  if (swift || has(AST_INPUT)) {
    steps["swift ast"] = ["bun", "scripts/gates/swift-ast.ts"];
    steps["swift ast fixtures"] = ["ast-grep", "test"];
  }
  if (swift || has(PERIPHERY_INPUT)) {
    steps.periphery = ["bun", "scripts/gates/swift-periphery.ts"];
  }
  return steps;
}
