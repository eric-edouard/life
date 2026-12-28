import { describe, expect, test as it } from "bun:test";

import { swiftGateStepsOf } from "./swift-check-steps";

describe("swiftGateStepsOf", () => {
  it("enables Swift AST and SwiftLint on Linux while keeping periphery macOS-only", () => {
    expect(Object.keys(swiftGateStepsOf([], true, "linux"))).toStrictEqual([
      "swiftlint",
      "swift ast",
      "swift ast fixtures",
    ]);
    expect(Object.keys(swiftGateStepsOf([], true, "darwin"))).toStrictEqual([
      "swiftlint",
      "swift ast",
      "swift ast fixtures",
      "periphery",
    ]);
    expect(swiftGateStepsOf([], true, "win32")).toStrictEqual({});
  });

  it("skips Swift gates on TS-only changes and runs only matching gates on config/baseline changes", () => {
    expect(
      swiftGateStepsOf(["apps/server/src/core/file.ts"], false, "linux")
    ).toStrictEqual({});
    expect(
      Object.keys(swiftGateStepsOf(["apps/ios/Life/App.swift"], false, "linux"))
    ).toStrictEqual(["swiftlint", "swift ast", "swift ast fixtures"]);
    expect(
      Object.keys(swiftGateStepsOf([".swiftlint.yml"], false, "linux"))
    ).toStrictEqual(["swiftlint"]);
    expect(
      Object.keys(
        swiftGateStepsOf(
          ["scripts/gates/swiftlint-baseline.json"],
          false,
          "linux"
        )
      )
    ).toStrictEqual(["swiftlint"]);
    expect(
      Object.keys(swiftGateStepsOf(["sgconfig.yml"], false, "linux"))
    ).toStrictEqual(["swift ast", "swift ast fixtures"]);
    expect(
      Object.keys(
        swiftGateStepsOf(["rules/swift/no-detached-task.yml"], false, "linux")
      )
    ).toStrictEqual(["swift ast", "swift ast fixtures"]);
    expect(
      Object.keys(
        swiftGateStepsOf(["scripts/gates/swift-ast.ts"], false, "linux")
      )
    ).toStrictEqual(["swift ast", "swift ast fixtures"]);
    expect(
      Object.keys(
        swiftGateStepsOf(
          ["scripts/gates/swift-ast-baseline.json"],
          false,
          "linux"
        )
      )
    ).toStrictEqual(["swift ast", "swift ast fixtures"]);
    expect(swiftGateStepsOf([".periphery.yml"], false, "linux")).toStrictEqual(
      {}
    );
    expect(
      Object.keys(swiftGateStepsOf([".periphery.yml"], false, "darwin"))
    ).toStrictEqual(["periphery"]);
  });
});
