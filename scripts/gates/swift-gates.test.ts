import { expect, test } from "bun:test";
import { isPreviewDebugOnly } from "./swift-ast";
import { isSwiftTest, swiftBaselineProblems } from "./swift-baseline";
import { swiftGateStepsOf } from "./swift-check-steps";

test("swift-gate-ratchet: rejects growth, stale allowances and increases from base", () => {
  expect(swiftBaselineProblems({ rule: 2 }, { rule: 2 }, { rule: 2 })).toEqual(
    []
  );
  expect(swiftBaselineProblems({ rule: 2 }, { rule: 3 })).toHaveLength(1);
  expect(swiftBaselineProblems({ rule: 2 }, { rule: 1 })).toHaveLength(1);
  expect(
    swiftBaselineProblems({ rule: 3 }, { rule: 3 }, { rule: 2 })
  ).toHaveLength(1);
  expect(swiftBaselineProblems({ rule: 0 }, {})).toHaveLength(1);
  expect(swiftBaselineProblems({}, { rule: 1 })).toHaveLength(1);
  expect(swiftBaselineProblems({ rule: -1 }, {})).not.toEqual([]);
});

test("Swift test exceptions are bounded to test files and targets", () => {
  expect(isSwiftTest("apps/ios/Kit/Tests/UploadTests/DriverTests.swift")).toBe(
    true
  );
  expect(isSwiftTest("apps/ios/Life/TestsView.swift")).toBe(false);
  expect(isSwiftTest("apps/ios/Life/E2E/FakeLife.swift")).toBe(false);
});

const debugOnly = (lines: string[]) =>
  isPreviewDebugOnly(
    lines.map((text, index) => ({ line: index + 1, text })),
    lines.length + 1
  );
test("previews require DEBUG through nested directives, else and compound conditions", () => {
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

test("Swift gates run on Swift/config changes and full checks, never plain TS pushes", () => {
  expect(
    swiftGateStepsOf(["apps/server/src/core/file.ts"], false, "darwin")
  ).toEqual({});
  expect(
    Object.keys(swiftGateStepsOf(["apps/ios/Life/App.swift"], false, "darwin"))
  ).toEqual(["swiftlint", "swift ast", "swift ast fixtures", "periphery"]);
  expect(swiftGateStepsOf([], true, "linux")).toEqual({});
  expect(Object.keys(swiftGateStepsOf([], true, "darwin"))).toHaveLength(4);
  expect(
    Object.keys(swiftGateStepsOf([".swiftlint.yml"], false, "darwin"))
  ).toEqual(["swiftlint"]);
  expect(
    Object.keys(
      swiftGateStepsOf(["rules/swift/no-detached-task.yml"], false, "darwin")
    )
  ).toEqual(["swift ast", "swift ast fixtures"]);
});
