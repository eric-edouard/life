import { describe, expect, it, test } from "bun:test";
import { baselineProblemsOf } from "./findings-baseline";
import { isPreviewDebugOnly } from "./swift-ast";
import { isSwiftTest } from "./swift-baseline";
import {
  peripheryPackagesOf,
  swiftCacheArgs,
  swiftGateStepsOf,
} from "./swift-check-steps";

test("swift-gate-ratchet: rejects growth and stale allowances (rises from base: baselines.test.ts)", (): void => {
  expect(baselineProblemsOf({ rule: 2 }, { rule: 2 })).toStrictEqual([]);
  expect(baselineProblemsOf({ rule: 2 }, { rule: 3 })).toHaveLength(1);
  expect(baselineProblemsOf({ rule: 2 }, { rule: 1 })).toHaveLength(1);
  expect(baselineProblemsOf({ rule: 0 }, {})).toHaveLength(1);
  expect(baselineProblemsOf({}, { rule: 1 })).toHaveLength(1);
  expect(baselineProblemsOf({ rule: -1 }, {})).not.toStrictEqual([]);
});

test("swift test exceptions are bounded to test files and targets", (): void => {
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
test("previews require DEBUG through nested directives, else and compound conditions", (): void => {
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

test("swift gates run on Swift/config changes and full checks, never plain TS pushes", (): void => {
  expect(
    swiftGateStepsOf(["apps/server/src/core/file.ts"], false, "darwin")
  ).toStrictEqual({});
  expect(
    Object.keys(swiftGateStepsOf(["apps/ios/Life/App.swift"], false, "darwin"))
  ).toStrictEqual(["swiftlint", "swift ast", "swift ast fixtures"]);
  expect(swiftGateStepsOf([], true, "linux")).toStrictEqual({});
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

describe("periphery-scopes-packages-and-reuses-spm-cache: shared wire reaches every client", (): void => {
  it("periphery-scopes-packages-and-reuses-spm-cache: shared wire reaches every client", (): void => {
    expect(
      peripheryPackagesOf(["apps/server/src/core/runtimes.ts"])
    ).toStrictEqual([]);
    expect(
      peripheryPackagesOf(["apps/mac/Sources/LifeApp/A.swift"])
    ).toStrictEqual(["life-mac"]);
    expect(peripheryPackagesOf(["apps/ios/Kit/Sources/A.swift"])).toStrictEqual(
      ["kit"]
    );
    expect(
      peripheryPackagesOf(["apps/ios/LifeWire/Sources/A.swift"])
    ).toHaveLength(4);
    expect(peripheryPackagesOf(["fixtures/a.json"])).toHaveLength(4);
    expect(peripheryPackagesOf(null)).toHaveLength(4);
    expect(swiftCacheArgs().slice(0, 5)).toStrictEqual([
      "-Xswiftc",
      "-cache-compile-job",
      "-Xswiftc",
      "-cas-path",
      "-Xswiftc",
    ]);
    expect(swiftCacheArgs().join(" ")).not.toContain("file-prefix-map");
  });
});
