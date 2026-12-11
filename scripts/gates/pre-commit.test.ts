import { describe, expect, test as it } from "bun:test";
import { access, constants, readFile } from "node:fs/promises";
import { shrinkBaselineOf } from "./findings-baseline";

describe("pre-commit hook and shrinkBaselineOf", () => {
  it("pre-commit hook is executable and stays scoped to cleanly staged files", async (): Promise<void> => {
    await access(".githooks/pre-commit", constants.X_OK);
    const body: string = await readFile(".githooks/pre-commit", "utf8");
    expect(body).toContain("core.quotePath=false diff --cached --name-only");
    expect(body).toContain('git diff --quiet -- "$f"');
    expect(body).toContain("xargs -0");
    expect(body).toContain("biome format --write");
    expect(body).toContain("swift format --in-place");
    expect(body).toContain("swiftlint lint --fix");
  });

  it("shrinkBaselineOf lowers stale counts, drops zeroed entries, preserves zeros, and never raises or adds", (): void => {
    const { next, shrunk } = shrinkBaselineOf(
      {
        "lint/a": 10,
        "lint/b": 3,
        "lint/c": 5,
        "lint/zero": 0,
        "other/x": 7,
      },
      {
        "lint/a": 8,
        "lint/b": 0,
        "lint/c": 9,
        "lint/new": 2,
        "lint/zero": 0,
      },
      ["lint/zero"],
      ["lint/"]
    );
    expect(shrunk).toBe(2);
    expect(next).toStrictEqual({
      "lint/a": 8,
      "lint/c": 5,
      "lint/zero": 0,
      "other/x": 7,
    });
  });
});
