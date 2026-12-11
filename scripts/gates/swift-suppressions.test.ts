import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

const SUPPRESSION = /swiftlint:disable|swift-format-ignore/g;

/** Each file's switched-off Swift lint or format checks, counted exactly: the list only shrinks (baselines.ts). */
const SWIFT_SUPPRESSIONS: Record<string, number> = {
  "apps/ios/LifeUI/LifeIcons.swift": 1,
};

export const suppressionsOf = (files: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(files).flatMap(([file, text]) => {
      const count = text.match(SUPPRESSION)?.length ?? 0;
      return count > 0 ? [[file, count]] : [];
    })
  );

test("swift-suppressions-ratchet: a new swiftlint:disable or swift-format-ignore fails", () => {
  expect(
    suppressionsOf({
      "a.swift":
        "// swiftlint:disable:next force_try\n// swift-format-ignore\nlet a = 1",
      "b.swift": "let b = 2",
    })
  ).toEqual({ "a.swift": 2 });
  const files = repoFiles(LIFE_CODE_DIR, ["apps"], [".swift"]);
  expect(
    suppressionsOf(
      Object.fromEntries(
        files.map((file) => [
          file,
          readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf8"),
        ])
      )
    )
  ).toEqual(SWIFT_SUPPRESSIONS);
});
