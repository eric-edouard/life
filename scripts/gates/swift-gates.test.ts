import { describe, expect, test as it } from "bun:test";

import { withoutNewSwiftRules } from "./baselines";
import { baselineProblemsOf } from "./findings-baseline";
import { isPreviewDebugOnly } from "./swift-ast";
import { isSwiftTest } from "./swift-baseline";
import ceilings from "./swift-ceilings.json" with { type: "json" };
import { swiftGateStepsOf } from "./swift-check-steps";
import { ceilingFindingsOf } from "./swift-lint";

it("swift-gate-ratchet: rejects growth and invalid allowances while allowing reductions within ceiling (rises from base: baselines.test.ts)", (): void => {
  expect(baselineProblemsOf({ rule: 2 }, { rule: 2 })).toStrictEqual([]);
  expect(baselineProblemsOf({ rule: 2 }, { rule: 3 })).toHaveLength(1);
  expect(baselineProblemsOf({ rule: 2 }, { rule: 1 })).toStrictEqual([]);
  expect(baselineProblemsOf({ rule: 0 }, {})).toStrictEqual([]);
  expect(baselineProblemsOf({}, { rule: 1 })).toHaveLength(1);
  expect(baselineProblemsOf({ rule: -1 }, {})).not.toStrictEqual([]);
});

it("swift test exceptions are bounded to test files and targets", (): void => {
  expect(isSwiftTest("apps/ios/Kit/Tests/UploadTests/DriverTests.swift")).toBe(
    true
  );
  expect(isSwiftTest("apps/ios/Life/TestsView.swift")).toBe(false);
  expect(isSwiftTest("apps/ios/Life/E2E/FakeLife.swift")).toBe(false);
});

const debugOnly = (lines: string[]): boolean =>
  isPreviewDebugOnly(
    lines.map(
      (text: string, index: number): { line: number; text: string } => ({
        line: index + 1,
        text,
      })
    ),
    lines.length + 1
  );
it("previews require DEBUG through nested directives, else and compound conditions", (): void => {
  expect(debugOnly([])).toBe(false);
  expect(debugOnly(["#if DEBUG"])).toBe(true);
  expect(debugOnly(["#if DEBUG", "#if os(iOS)"])).toBe(true);
  expect(debugOnly(["#if DEBUG", "#else"])).toBe(false);
  expect(debugOnly(["#if DEBUG", "#endif"])).toBe(false);
  expect(debugOnly(["#if DEBUG && os(iOS)"])).toBe(true);
  expect(debugOnly(["#if DEBUG || os(iOS)"])).toBe(false);
  expect(debugOnly(["#if !DEBUG", "#else"])).toBe(true);
  expect(debugOnly(["#if os(iOS)", "#elseif DEBUG"])).toBe(true);
  expect(debugOnly(["#if RELEASE", "#elseif OTHER", "#else"])).toBe(false);
  expect(debugOnly(["#if DEBUG > 0"])).toBe(false);
});

it("swift gates run on Swift/config changes and full checks, never plain TS pushes", (): void => {
  expect(
    swiftGateStepsOf(["apps/server/src/core/file.ts"], false, "darwin")
  ).toStrictEqual({});
  expect(
    Object.keys(swiftGateStepsOf(["apps/ios/Life/App.swift"], false, "darwin"))
  ).toStrictEqual([
    "swiftlint",
    "swift ast",
    "swift ast fixtures",
    "periphery",
  ]);
  expect(Object.keys(swiftGateStepsOf([], true, "linux"))).toStrictEqual([
    "swiftlint",
    "swift ast",
    "swift ast fixtures",
  ]);
  expect(swiftGateStepsOf([], true, "win32")).toStrictEqual({});
  expect(Object.keys(swiftGateStepsOf([], true, "darwin"))).toHaveLength(4);
  expect(
    Object.keys(swiftGateStepsOf([".swiftlint.yml"], false, "darwin"))
  ).toStrictEqual(["swiftlint"]);
  expect(
    Object.keys(
      swiftGateStepsOf(["rules/swift/no-detached-task.yml"], false, "darwin")
    )
  ).toStrictEqual(["swift ast", "swift ast fixtures"]);
});

describe("swift ratchets", (): void => {
  it("swift-size-ceilings: a size past the codebase's worst fails, production and tests apart", (): void => {
    const found = (key: string, path: string, size: number): string[] =>
      ceilingFindingsOf([
        { key, line: 1, message: `${key}: currently spans ${size}`, path },
      ]).map((finding): string => finding.key);
    const limit = ceilings.function_body_length.production;
    const source = "apps/ios/Kit/Sources/A/A.swift";
    const tests = "apps/ios/Kit/Tests/ATests/A.swift";
    expect(found("function_body_length", source, limit)).toStrictEqual([]);
    expect(found("function_body_length", source, limit + 1)).toStrictEqual([
      "ceiling/function_body_length",
    ]);
    expect(found("function_body_length", tests, limit + 1)).toStrictEqual([]);
    expect(found("force_try", source, Number.MAX_SAFE_INTEGER)).toStrictEqual(
      []
    );
  });

  it("swift-new-ast-rule: only a rule the base lacked may add its count", (): void => {
    const kept = {
      // No `swift-` prefix, and a rule with no file at the head: neither is a new rule.
      "made-up": 1,
      "swift-fake": 1,
      "swift-unchecked-sendable:a/b.swift:x": 1,
    };
    const inventory = { ...kept, "swift-new": 1 };
    const isAtBase = (path: string): boolean =>
      path === "rules/swift/unchecked-sendable.yml";
    const hasAtHead = (path: string): boolean =>
      path !== "rules/swift/fake.yml";
    expect(
      withoutNewSwiftRules(
        "scripts/gates/swift-ast-baseline.json",
        inventory,
        isAtBase,
        hasAtHead
      )
    ).toStrictEqual(kept);
    expect(
      withoutNewSwiftRules(
        "scripts/gates/other.json",
        inventory,
        isAtBase,
        hasAtHead
      )
    ).toStrictEqual(inventory);
  });
});
