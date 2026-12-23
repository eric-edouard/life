import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { labelsOf } from "./hosted-failures";

// Captured from tsc, Bun and the SwiftLint gate in a synthetic Git repository.
const types =
  "sample.ts(1,7): error TS2322: Type 'number' is not assignable to type 'string'.";
const assertion = `bun test v1.4.2 (744846f84)

sample.test.ts:
1 | import { test, expect } from "bun:test";
2 | test("keeps the count", () => {
3 |   expect(2).toBe(1);
                ^
error: expect(received).toBe(expected)

Expected: 1
Received: 2

      at <anonymous> (${Bun.env.GITHUB_WORKSPACE ?? process.cwd()}/sample.test.ts:3:13)
(fail) keeps the count [0.18ms]

 0 pass
 1 fail
 1 expect() calls
Ran 1 test across 1 file. [655.00ms]`;
const swift = `finding scripts/gates/swiftlint-baseline.json: production/force_try: fc22bfa5e0f3fe4de6b878402b5b35e2a18465eaef3c61efde8533d6d8021873
scripts/gates/swiftlint-baseline.json:1: production/force_try: 1 findings, ceiling 0; remove new findings`;

const logOf = (sha: string, body: string, gate = "types"): string =>
  [
    `checked static ${sha}`,
    `##[group]${gate} (1.3s)`,
    ...body.split("\n"),
    `[1.3s] ${gate} failed (1)`,
    `error: Failed hosted checks: ${gate}`,
  ]
    .map((line) => `2026-12-17T13:26:11.6004191Z ${line}`)
    .join("\n");
const compare = (head: string, base: string, gate = "types"): string[] =>
  labelsOf(
    "static",
    "head",
    "base",
    logOf("head", head, gate),
    logOf("base", base, gate),
    (_, file) => (file.startsWith("/") ? undefined : "same source")
  );

describe("whole failed gates on the exact base", () => {
  test("timestamps, ANSI, durations and line moves are noise but source changes are new", () => {
    const moved = types.replace("1,7", "200,9");
    expect(compare(moved, Bun.color("red", "ansi") + types)).toStrictEqual([
      "inherited: static / types",
    ]);
    expect(
      labelsOf(
        "static",
        "head",
        "base",
        logOf("head", moved),
        logOf("base", types),
        (sha) => sha
      )[0]
    ).toStartWith("new:");
  });
  test("a known error cannot hide an extra diagnostic, crash or duplicate", () => {
    for (const more of [
      types,
      "error TS5083: Cannot read file",
      "Segmentation fault (core dumped)",
    ]) {
      expect(compare(`${types}\n${more}`, types)).toStrictEqual([
        `new: static / types: ${more}`,
      ]);
    }
  });
  test("compares the entire Bun expectation including received values", () => {
    expect(
      compare(
        assertion
          .replace("0.18ms", "9.24ms")
          .replace("3 |", "4 |")
          .replace(":3:13", ":4:13"),
        assertion,
        "test"
      )
    ).toStrictEqual(["inherited: static / test"]);
    expect(
      compare(
        assertion.replace("Received: 2", "Received: 3"),
        assertion,
        "test"
      )[0]
    ).toStartWith("new:");
  });
});

describe("hosted checkout paths", () => {
  test("matches the full Swift extension path inside a compiler diagnostic", () => {
    const file = "apps/ios/Kit/Foo+Bar.swift";
    const diagnostic = `/Users/runner/work/life/life/${file}:12:5: error: cannot find 'value' in scope`;
    const gate = (sha: string, line: string): string =>
      logOf(sha, line, "swift test").replace("checked static", "checked apple");
    const result = (line: string): string[] =>
      labelsOf(
        "apple",
        "head",
        "base",
        gate("head", line),
        gate("base", diagnostic),
        (_, path) =>
          path === file || path === "apps/ios/Kit/Other+Bar.swift"
            ? "print(value)"
            : undefined
      );
    expect(result(diagnostic)).toStrictEqual(["inherited: apple / swift test"]);
    expect(result(diagnostic.replace("Foo+", "Other+"))[0]).toStartWith("new:");
    expect(result(diagnostic.replace("value", "other"))[0]).toStartWith("new:");
  });
  test("resolves Apple stack frames to repository files in the Linux comparison job", () => {
    // Bun printed this frame outside the gate blocks in macOS job 154414655847.
    const stack =
      "      at /Users/runner/work/life/life/scripts/gates/hosted-check.ts:374:15";
    const relative = stack.replace("/Users/runner/work/life/life/", "");
    expect(compare(stack, relative, "swift ast")).toStrictEqual([
      "inherited: static / swift ast",
    ]);
    const outside = stack.replace("/life/life/", "/other/other/");
    expect(compare(outside, outside, "swift ast")[0]).toStartWith("new:");
  });
});

describe("comparison evidence", () => {
  test("a failed Mac group, which has no base check, is reported as not compared", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hosted-failures-"));
    const steps = [{ conclusion: "failure", name: "Run synthetic checks" }];
    const jobs = ["Linux", "Mac", "Base / Linux", "Linux missing base"].map(
      (name, id) => ({
        conclusion: "failure",
        id,
        name,
        steps,
      })
    );
    await Bun.write(join(dir, "jobs.json"), JSON.stringify({ jobs }));
    await Bun.write(join(dir, "0.log"), logOf("head", "same error"));
    await Bun.write(
      join(dir, "1.log"),
      logOf("head", "swift error").replace("checked static", "checked apple")
    );
    await Bun.write(join(dir, "2.log"), logOf("base", "same error"));
    await Bun.write(
      join(dir, "3.log"),
      logOf("head", "voice error").replace("checked static", "checked voice")
    );
    const { exitCode, stdout } = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, "hosted-failures.ts")],
      {
        env: {
          ...Bun.env,
          BASE: "base",
          GITHUB_SHA: "head",
          MATRIX: JSON.stringify([
            { group: "static", label: "Linux", runner: "ubuntu-24.04" },
            { group: "apple", label: "Mac", runner: "macos-15" },
            {
              group: "voice",
              label: "Linux missing base",
              runner: "ubuntu-24.04",
            },
          ]),
          RUNNER_TEMP: dir,
        },
      }
    );
    expect(exitCode).toBe(0);
    expect(stdout.toString().trim().split("\n").toSorted()).toStrictEqual([
      "Comparing head head with main base base",
      "inherited: static / types",
      "new: voice / types: voice error",
      "not compared: Mac: no base check ran (Mac groups never start one)",
    ]);
  });
  test("a killed gate cannot inherit a shared prefix or a different exit code", () => {
    const complete = logOf("base", assertion, "test");
    const head = logOf("head", assertion, "test");
    for (const log of [
      logOf("head", assertion.split(" 0 pass")[0] ?? "", "test"),
      head.replace("failed (1)", "failed (137)"),
    ]) {
      expect(
        labelsOf("static", "head", "base", log, complete, () => "same")[0]
      ).toStartWith("new:");
    }
  });
  test("rejects SwiftLint ceilings with higher counts or replaced members", () => {
    expect(compare(swift, swift, "swiftlint")).toStrictEqual([
      "inherited: static / swiftlint",
    ]);
    for (const changed of [
      swift.replace("1 findings", "2 findings"),
      swift.replace("fc22", "abcd"),
    ]) {
      expect(compare(changed, swift, "swiftlint")[0]).toStartWith("new:");
    }
  });
  test("missing, stale, wrong-gate and truncated baselines give no credit", () => {
    for (const log of [
      "",
      logOf("old", types),
      logOf("base", types, "design types"),
      logOf("base", types).replace("error: Failed hosted checks: types", ""),
    ]) {
      expect(
        labelsOf(
          "static",
          "head",
          "base",
          logOf("head", types),
          log,
          () => "source"
        )[0]
      ).toStartWith("new:");
    }
  });

  test("enforces matching scope lines between head and base and fails closed on pre-PR or mismatched baselines", () => {
    const withScope = (
      sha: string,
      scope: string | undefined,
      body: string,
      gate = "test"
    ): string =>
      [
        `checked application ${sha}`,
        ...(scope === undefined ? [] : [`scope application ${scope}`]),
        `##[group]${gate} (1.3s)`,
        ...body.split("\n"),
        `[1.3s] ${gate} failed (1)`,
        `error: Failed hosted checks: ${gate}`,
      ]
        .map((line) => `2026-12-17T13:26:11.6004191Z ${line}`)
        .join("\n");
    const scopedSig =
      '[["test",["bun","test","--changed=<diff>","./apps/server/src/"]]]';
    const fullSig =
      '[["test",["bun","test","./apps/server/src/","./scripts/"]]]';
    const lookup = (_: string, file: string): string | undefined =>
      file.startsWith("/") ? undefined : "same source";

    // Matching scoped signatures inherit identical failures.
    expect(
      labelsOf(
        "application",
        "head",
        "base",
        withScope("head", scopedSig, assertion),
        withScope("base", scopedSig, assertion),
        lookup
      )
    ).toStrictEqual(["inherited: application / test"]);

    // Scoped head vs full base fails closed.
    expect(
      labelsOf(
        "application",
        "head",
        "base",
        withScope("head", scopedSig, assertion),
        withScope("base", fullSig, assertion),
        lookup
      )
    ).toStrictEqual(["new: application: scope mismatch between head and base"]);

    // Scoped head vs pre-PR base lacking a scope line fails closed.
    expect(
      labelsOf(
        "application",
        "head",
        "base",
        withScope("head", scopedSig, assertion),
        withScope("base", undefined, assertion),
        lookup
      )
    ).toStrictEqual(["new: application: scope mismatch between head and base"]);

    // When base passed (empty base log), actual head failure diagnostics are still reported.
    expect(
      labelsOf(
        "application",
        "head",
        "base",
        withScope("head", scopedSig, assertion),
        "",
        lookup
      )[0]
    ).toStartWith("new: application / test:");
  });
});
